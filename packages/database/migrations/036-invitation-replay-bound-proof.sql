-- The verifier is distinct from the response retry digest and requires the raw
-- bearer and retry key to recompute. Existing consumed rows have no verifier.
ALTER TABLE public.survey_invitations ADD COLUMN replay_verifier bytea
    CHECK (replay_verifier IS NULL OR (consumed AND octet_length(replay_verifier) = 32));

CREATE FUNCTION public.resolve_bound_survey_invitation(p_token_hash bytea, p_replay_verifier bytea)
RETURNS TABLE (id uuid, definition jsonb)
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT v.id, v.definition
    FROM public.survey_invitations i
    JOIN public.distributions d ON d.survey_version_id = i.survey_version_id AND d.eligibility_mode = 'invitation'
    JOIN public.survey_versions v ON v.id = i.survey_version_id
    JOIN public.surveys s ON s.id = v.survey_id AND s.status = 'published'
    WHERE i.token_hash = p_token_hash AND i.expires_at > clock_timestamp()
      AND (NOT i.consumed OR i.replay_verifier = p_replay_verifier)
$$;

CREATE FUNCTION public.accept_bound_survey_invitation(
    p_token_hash bytea, p_version uuid, p_retry_key_hash bytea, p_payload_hash bytea, p_answers jsonb, p_replay_verifier bytea
)
RETURNS TABLE (outcome text, receipt_id uuid, accepted_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_distribution_hash bytea;
    v_invitation public.survey_invitations%ROWTYPE;
    v_response public.responses%ROWTYPE;
    v_outcome text;
    v_receipt_id uuid;
    v_accepted_at timestamptz;
BEGIN
    IF p_replay_verifier IS NULL OR octet_length(p_replay_verifier) <> 32 THEN
        RETURN QUERY SELECT 'closed'::text, NULL::uuid, NULL::timestamptz;
        RETURN;
    END IF;

    -- Match collection/closure's survey lock before taking the per-invitation lock.
    SELECT d.token_hash INTO v_distribution_hash
    FROM public.survey_invitations i
    JOIN public.distributions d ON d.survey_version_id = i.survey_version_id AND d.eligibility_mode = 'invitation'
    JOIN public.survey_versions v ON v.id = d.survey_version_id
    JOIN public.surveys s ON s.id = v.survey_id AND s.status = 'published'
    WHERE i.token_hash = p_token_hash AND i.survey_version_id = p_version
    FOR SHARE OF s;
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'closed'::text, NULL::uuid, NULL::timestamptz;
        RETURN;
    END IF;

    SELECT i.* INTO v_invitation FROM public.survey_invitations i
    WHERE i.token_hash = p_token_hash AND i.survey_version_id = p_version FOR UPDATE;
    IF NOT FOUND OR v_invitation.expires_at <= clock_timestamp() THEN
        RETURN QUERY SELECT 'closed'::text, NULL::uuid, NULL::timestamptz;
        RETURN;
    END IF;

    IF v_invitation.consumed THEN
        -- Pre-upgrade consumption has no verifier and cannot be replayed.
        IF v_invitation.replay_verifier IS DISTINCT FROM p_replay_verifier THEN
            RETURN QUERY SELECT 'closed'::text, NULL::uuid, NULL::timestamptz;
            RETURN;
        END IF;
        SELECT r.* INTO v_response FROM public.responses r
        WHERE r.survey_version_id = p_version AND r.retry_key_hash = p_retry_key_hash;
        IF NOT FOUND THEN
            RETURN QUERY SELECT 'closed'::text, NULL::uuid, NULL::timestamptz;
        ELSIF v_response.payload_hash = p_payload_hash AND v_response.answers = p_answers THEN
            RETURN QUERY SELECT 'retry'::text, v_response.id, v_response.accepted_at;
        ELSE
            RETURN QUERY SELECT 'conflict'::text, NULL::uuid, NULL::timestamptz;
        END IF;
        RETURN;
    END IF;

    BEGIN
        SELECT a.outcome, a.receipt_id, a.accepted_at
        INTO v_outcome, v_receipt_id, v_accepted_at
        FROM public.accept_response_internal(v_distribution_hash, p_version, p_retry_key_hash, p_payload_hash, p_answers) a;

        -- The insert can wait on a competing retry key. Roll back it if the invitation expired meanwhile.
        IF v_invitation.expires_at <= clock_timestamp() THEN
            RAISE SQLSTATE 'HI035';
        END IF;
        IF v_outcome = 'accepted' THEN
            UPDATE public.survey_invitations
            SET consumed = true, replay_verifier = p_replay_verifier
            WHERE token_hash = p_token_hash;
            RETURN QUERY SELECT v_outcome, v_receipt_id, v_accepted_at;
        ELSE
            -- A different unused invitation with a repeated key never consumes or discloses an earlier receipt.
            RETURN QUERY SELECT 'conflict'::text, NULL::uuid, NULL::timestamptz;
        END IF;
    EXCEPTION WHEN SQLSTATE 'HI035' THEN
        RETURN QUERY SELECT 'closed'::text, NULL::uuid, NULL::timestamptz;
    END;
END
$$;

REVOKE ALL ON FUNCTION public.resolve_bound_survey_invitation(bytea, bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.accept_bound_survey_invitation(bytea, uuid, bytea, bytea, jsonb, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_bound_survey_invitation(bytea, bytea) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.accept_bound_survey_invitation(bytea, uuid, bytea, bytea, jsonb, bytea) TO helpinsights_app;

DROP FUNCTION public.resolve_survey_invitation(bytea, bytea);
DROP FUNCTION public.accept_survey_invitation(bytea, uuid, bytea, bytea, jsonb);
