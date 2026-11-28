ALTER TABLE public.live_sessions
    DROP CONSTRAINT live_sessions_mode_check,
    ADD CONSTRAINT live_sessions_mode_check
        CHECK (mode IN ('live_poll', 'game_show', 'classroom_learning', 'formal_assessment'));

ALTER POLICY create_hosted_lobbies ON public.live_sessions
    WITH CHECK (
        mode IN ('live_poll', 'game_show', 'classroom_learning')
        AND public.live_version_is_open(quiz_version_id)
        AND host_id = nullif(current_setting('helpinsights.actor_id', true), '')::uuid
        AND EXISTS (
            SELECT 1 FROM public.survey_versions v JOIN public.surveys s ON s.id = v.survey_id
            WHERE v.id = quiz_version_id AND s.status = 'published'
              AND public.workspace_role(s.workspace_id) IN ('owner', 'editor')
        )
    );

CREATE TABLE public.live_assessment_rooms (
    session_id uuid PRIMARY KEY REFERENCES public.live_sessions (id) ON DELETE CASCADE,
    university_policy_id uuid NOT NULL REFERENCES public.university_eligibility_policies (id)
);

CREATE TABLE public.live_assessment_attempts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id uuid NOT NULL REFERENCES public.live_assessment_rooms (session_id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES public.users (id),
    UNIQUE (session_id, user_id)
);

ALTER TABLE public.live_assessment_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.live_assessment_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.live_assessment_rooms, public.live_assessment_attempts FROM PUBLIC, helpinsights_app;

CREATE FUNCTION public.lock_live_assessment_actor(p_proof bytea)
RETURNS uuid LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT actor.id FROM public.sessions s
    JOIN public.resolve_session(p_proof) actor ON actor.id = s.user_id
    WHERE s.token_hash = p_proof AND s.institutional_issuer IS NOT NULL
        AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
    FOR SHARE OF s
$$;

CREATE FUNCTION public.create_live_assessment(
    p_proof bytea, p_survey uuid, p_version uuid, p_pin_hash bytea
)
RETURNS TABLE (outcome text, lobby jsonb)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_actor uuid := public.lock_live_assessment_actor(p_proof);
    v_workspace uuid;
    v_version uuid;
    v_definition jsonb;
    v_policy uuid;
    v_room public.live_sessions%ROWTYPE;
BEGIN
    IF v_actor IS NULL THEN RETURN QUERY SELECT 'unauthorised'::text, NULL::jsonb; RETURN; END IF;

    -- Ordinary publication and closure lock this survey row first.
    SELECT s.workspace_id INTO v_workspace
    FROM public.surveys s
    JOIN public.workspace_memberships m ON m.workspace_id = s.workspace_id AND m.user_id = v_actor
    WHERE s.id = p_survey AND s.status = 'published' AND m.role IN ('owner', 'editor')
    FOR SHARE OF s, m;
    IF NOT FOUND THEN RETURN QUERY SELECT 'forbidden'::text, NULL::jsonb; RETURN; END IF;

    SELECT v.id, v.definition INTO v_version, v_definition FROM public.survey_versions v
    WHERE v.survey_id = p_survey ORDER BY v.version DESC LIMIT 1;
    IF v_version IS DISTINCT FROM p_version THEN
        RETURN QUERY SELECT 'conflict'::text, NULL::jsonb; RETURN;
    END IF;

    SELECT p.id INTO v_policy FROM public.distributions d
    JOIN public.university_eligibility_policies p ON p.id = d.university_policy_id
    WHERE d.survey_version_id = v_version AND d.eligibility_mode = 'university'
        AND p.workspace_id = v_workspace AND p.approved_at <= clock_timestamp() AND p.withdrawn_at IS NULL
    FOR SHARE OF d, p;
    IF NOT FOUND OR EXISTS (
        SELECT 1 FROM public.research_consent_versions c WHERE c.survey_version_id = v_version
    ) THEN
        RETURN QUERY SELECT 'forbidden'::text, NULL::jsonb; RETURN;
    END IF;

    IF NOT (
        SELECT count(*) >= 2 AND bool_and(q.question->>'type' = 'single_choice' AND NOT (q.question ? 'visibleWhen'))
        FROM jsonb_path_query(v_definition, '$.pages[*].questions[*]') q(question)
    ) THEN
        RETURN QUERY SELECT 'invalid'::text, NULL::jsonb; RETURN;
    END IF;

    INSERT INTO public.live_sessions (quiz_version_id, host_id, mode, pin_hash)
    VALUES (v_version, v_actor, 'formal_assessment', p_pin_hash)
    ON CONFLICT (pin_hash) DO NOTHING RETURNING * INTO v_room;
    IF NOT FOUND THEN RETURN QUERY SELECT 'pin_conflict'::text, NULL::jsonb; RETURN; END IF;

    INSERT INTO public.live_assessment_rooms (session_id, university_policy_id) VALUES (v_room.id, v_policy);
    RETURN QUERY SELECT 'accepted'::text, jsonb_build_object(
        'id', v_room.id, 'mode', v_room.mode, 'state', v_room.state, 'revision', v_room.revision,
        'quizVersionId', v_room.quiz_version_id, 'pinExpiresAt', v_room.pin_expires_at
    );
END
$$;

CREATE FUNCTION public.access_live_assessment_attempt(p_proof bytea, p_pin_hash bytea, p_room uuid)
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
BEGIN
    IF v_actor IS NULL THEN RETURN QUERY SELECT 'unauthorised'::text, NULL::uuid, NULL::uuid; RETURN; END IF;
    IF v_join = (p_room IS NOT NULL) THEN
        RETURN QUERY SELECT 'forbidden'::text, NULL::uuid, NULL::uuid; RETURN;
    END IF;

    IF v_join AND NOT public.consume_live_join_budget() THEN
        RETURN QUERY SELECT 'rate_limited'::text, NULL::uuid, NULL::uuid; RETURN;
    END IF;

    SELECT s.id, configuration.university_policy_id INTO v_room, v_policy
    FROM public.live_sessions s
    JOIN public.live_assessment_rooms configuration ON configuration.session_id = s.id
    WHERE s.mode = 'formal_assessment' AND (
        (v_join AND s.pin_hash = p_pin_hash AND s.state = 'lobby' AND s.pin_expires_at > clock_timestamp())
        OR (NOT v_join AND s.id = p_room)
    )
    FOR SHARE OF s, configuration;
    IF NOT FOUND THEN RETURN QUERY SELECT 'forbidden'::text, NULL::uuid, NULL::uuid; RETURN; END IF;

    PERFORM 1 FROM public.university_eligibility_policies p
    JOIN public.university_eligibility_grants g ON g.policy_id = p.id AND g.user_id = v_actor
    WHERE p.id = v_policy AND p.approved_at <= clock_timestamp() AND p.withdrawn_at IS NULL
        AND g.expires_at > clock_timestamp()
    FOR SHARE OF p, g;
    IF NOT FOUND THEN RETURN QUERY SELECT 'forbidden'::text, NULL::uuid, NULL::uuid; RETURN; END IF;

    IF v_join THEN
        INSERT INTO public.live_assessment_attempts (session_id, user_id)
        VALUES (v_room, v_actor) ON CONFLICT (session_id, user_id) DO NOTHING;
    END IF;

    -- The subsequent read sees the committed winner of a concurrent insert.
    SELECT a.id INTO v_attempt FROM public.live_assessment_attempts a
    WHERE a.session_id = v_room AND a.user_id = v_actor;
    IF NOT FOUND THEN RETURN QUERY SELECT 'forbidden'::text, NULL::uuid, NULL::uuid; RETURN; END IF;
    RETURN QUERY SELECT 'accepted'::text, v_room, v_attempt;
END
$$;

REVOKE ALL ON FUNCTION public.lock_live_assessment_actor(bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_live_assessment(bytea, uuid, uuid, bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.access_live_assessment_attempt(bytea, bytea, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_live_assessment(bytea, uuid, uuid, bytea) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.access_live_assessment_attempt(bytea, bytea, uuid) TO helpinsights_app;
