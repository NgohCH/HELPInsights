-- Time-based predicates can qualify before a PostgreSQL row lock waits.
CREATE OR REPLACE FUNCTION public.lock_live_assessment_actor(p_proof bytea)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_actor uuid;
    v_expires_at timestamptz;
BEGIN
    SELECT s.user_id, s.expires_at INTO v_actor, v_expires_at
    FROM public.sessions s
    WHERE s.token_hash = p_proof AND s.institutional_issuer IS NOT NULL
        AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
    FOR SHARE OF s;

    IF v_expires_at > clock_timestamp() AND EXISTS (
        SELECT 1 FROM public.resolve_session(p_proof) actor WHERE actor.id = v_actor
    ) THEN
        RETURN v_actor;
    END IF;
    RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION public.access_live_assessment_attempt(p_proof bytea, p_pin_hash bytea, p_room uuid)
RETURNS TABLE (outcome text, room_id uuid, attempt_id uuid)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_actor uuid := public.lock_live_assessment_actor(p_proof);
    v_room uuid;
    v_policy uuid;
    v_attempt uuid;
    v_join boolean := p_pin_hash IS NOT NULL;
    v_pin_expires_at timestamptz;
    v_grant_expires_at timestamptz;
    v_access_expires_at timestamptz;
    v_denial text;
BEGIN
    IF v_actor IS NULL THEN RETURN QUERY SELECT 'unauthorised'::text, NULL::uuid, NULL::uuid; RETURN; END IF;
    IF v_join = (p_room IS NOT NULL) THEN
        RETURN QUERY SELECT 'forbidden'::text, NULL::uuid, NULL::uuid; RETURN;
    END IF;

    IF v_join AND NOT public.consume_live_join_budget() THEN
        RETURN QUERY SELECT 'rate_limited'::text, NULL::uuid, NULL::uuid; RETURN;
    END IF;

    SELECT s.id, configuration.university_policy_id, CASE WHEN v_join THEN s.pin_expires_at END
    INTO v_room, v_policy, v_pin_expires_at
    FROM public.live_sessions s
    JOIN public.live_assessment_rooms configuration ON configuration.session_id = s.id
    WHERE s.mode = 'formal_assessment' AND (
        (v_join AND s.pin_hash = p_pin_hash AND s.state = 'lobby' AND s.pin_expires_at > clock_timestamp())
        OR (NOT v_join AND s.id = p_room)
    )
    FOR SHARE OF s, configuration;
    IF NOT FOUND THEN RETURN QUERY SELECT 'forbidden'::text, NULL::uuid, NULL::uuid; RETURN; END IF;

    SELECT g.expires_at INTO v_grant_expires_at FROM public.university_eligibility_policies p
    JOIN public.university_eligibility_grants g ON g.policy_id = p.id AND g.user_id = v_actor
    WHERE p.id = v_policy AND p.approved_at <= clock_timestamp() AND p.withdrawn_at IS NULL
        AND g.expires_at > clock_timestamp()
    FOR SHARE OF p, g;
    IF NOT FOUND THEN RETURN QUERY SELECT 'forbidden'::text, NULL::uuid, NULL::uuid; RETURN; END IF;

    v_access_expires_at := least(v_grant_expires_at, v_pin_expires_at);
    IF public.lock_live_assessment_actor(p_proof) IS DISTINCT FROM v_actor THEN
        RETURN QUERY SELECT 'unauthorised'::text, NULL::uuid, NULL::uuid; RETURN;
    END IF;
    IF v_access_expires_at <= clock_timestamp() THEN
        RETURN QUERY SELECT 'forbidden'::text, NULL::uuid, NULL::uuid; RETURN;
    END IF;

    BEGIN
        IF v_join THEN
            INSERT INTO public.live_assessment_attempts (session_id, user_id)
            VALUES (v_room, v_actor) ON CONFLICT (session_id, user_id) DO NOTHING;
        END IF;

        SELECT a.id INTO v_attempt FROM public.live_assessment_attempts a
        WHERE a.session_id = v_room AND a.user_id = v_actor;

        -- The unique insert can wait on an uncommitted competing attempt.
        -- If time expired during that wait, roll back only this new write.
        IF public.lock_live_assessment_actor(p_proof) IS DISTINCT FROM v_actor THEN
            v_denial := 'unauthorised';
        ELSIF v_access_expires_at <= clock_timestamp() OR v_attempt IS NULL THEN
            v_denial := 'forbidden';
        END IF;
        IF v_denial IS NOT NULL THEN
            RAISE SQLSTATE 'P0321' USING MESSAGE = 'Formal admission expired or unavailable';
        END IF;
    EXCEPTION WHEN SQLSTATE 'P0321' THEN
        RETURN QUERY SELECT v_denial, NULL::uuid, NULL::uuid; RETURN;
    END;

    RETURN QUERY SELECT 'accepted'::text, v_room, v_attempt;
END
$$;
