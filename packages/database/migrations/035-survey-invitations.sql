ALTER TABLE public.distributions DROP CONSTRAINT distributions_eligibility_mode_check;
ALTER TABLE public.distributions ADD CONSTRAINT distributions_eligibility_mode_check CHECK (
    (eligibility_mode IN ('open', 'registry-synthetic', 'invitation') AND university_policy_id IS NULL)
    OR (eligibility_mode = 'university' AND university_policy_id IS NOT NULL)
);

-- Older applications must also fail closed on this audience.
CREATE OR REPLACE FUNCTION public.resolve_collection_distribution(p_token_hash bytea)
RETURNS TABLE (id uuid, definition jsonb, eligibility_mode text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT v.id, CASE WHEN d.eligibility_mode <> 'university' THEN v.definition END, d.eligibility_mode
    FROM public.resolve_distribution(p_token_hash) v
    JOIN public.distributions d ON d.token_hash = p_token_hash AND d.survey_version_id = v.id
    WHERE d.eligibility_mode IN ('open', 'registry-synthetic', 'university')
$$;

CREATE TABLE public.survey_invitations (
    token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
    survey_version_id uuid NOT NULL REFERENCES public.distributions (survey_version_id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
    consumed boolean NOT NULL DEFAULT false
);
CREATE INDEX survey_invitations_version_expiry ON public.survey_invitations (survey_version_id, expires_at);
ALTER TABLE public.survey_invitations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.survey_invitations FROM PUBLIC, helpinsights_app;

CREATE FUNCTION public.survey_invitation_publications(p_survey uuid)
RETURNS TABLE (id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT v.id
    FROM public.survey_versions v
    JOIN public.distributions d ON d.survey_version_id = v.id AND d.eligibility_mode = 'invitation'
    JOIN public.surveys s ON s.id = v.survey_id
    JOIN public.workspace_memberships m ON m.workspace_id = s.workspace_id
    WHERE s.id = p_survey
      AND m.user_id = nullif(current_setting('helpinsights.actor_id', true), '')::uuid
      AND nullif(current_setting('helpinsights.public_creator_workspace', true), '') IS NULL
$$;

CREATE FUNCTION public.issue_survey_invitation(p_survey uuid, p_version uuid, p_token_hash bytea)
RETURNS TABLE (outcome text, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_workspace uuid;
    v_now timestamptz;
    v_expiry timestamptz;
    v_workspace_count bigint;
    v_version_count bigint;
BEGIN
    SELECT s.workspace_id INTO v_workspace
    FROM public.surveys s
    JOIN public.workspace_memberships m ON m.workspace_id = s.workspace_id
    WHERE s.id = p_survey AND s.status = 'published' AND s.privacy_mode = 'anonymous'
      AND m.role IN ('owner', 'editor')
      AND m.user_id = nullif(current_setting('helpinsights.actor_id', true), '')::uuid
      AND nullif(current_setting('helpinsights.public_creator_workspace', true), '') IS NULL
    FOR UPDATE OF s FOR SHARE OF m;
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'unavailable'::text, NULL::timestamptz;
        RETURN;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.survey_versions v
        JOIN public.distributions d ON d.survey_version_id = v.id AND d.eligibility_mode = 'invitation'
        WHERE v.id = p_version AND v.survey_id = p_survey
          AND v.version = (SELECT max(latest.version) FROM public.survey_versions latest WHERE latest.survey_id = p_survey)
    ) THEN
        RETURN QUERY SELECT 'wrong_version'::text, NULL::timestamptz;
        RETURN;
    END IF;

    -- Serialize only issuances within a workspace. Collection never takes this lock.
    PERFORM pg_advisory_xact_lock(hashtextextended('helpinsights.survey-invitations:' || v_workspace::text, 0));
    v_now := clock_timestamp();
    DELETE FROM public.survey_invitations i
    USING public.survey_versions v, public.surveys s
    WHERE v.id = i.survey_version_id AND s.id = v.survey_id AND s.workspace_id = v_workspace
      AND i.expires_at <= v_now - interval '45 minutes';

    SELECT count(*), count(*) FILTER (WHERE i.survey_version_id = p_version)
    INTO v_workspace_count, v_version_count
    FROM public.survey_invitations i
    JOIN public.survey_versions v ON v.id = i.survey_version_id
    JOIN public.surveys s ON s.id = v.survey_id
    WHERE s.workspace_id = v_workspace AND i.expires_at > v_now - interval '45 minutes';
    IF v_workspace_count >= 100 OR v_version_count >= 20 THEN
        RETURN QUERY SELECT 'rate_limited'::text, NULL::timestamptz;
        RETURN;
    END IF;

    v_expiry := v_now + interval '15 minutes';
    INSERT INTO public.survey_invitations (token_hash, survey_version_id, expires_at)
    VALUES (p_token_hash, p_version, v_expiry);
    RETURN QUERY SELECT 'issued'::text, v_expiry;
END
$$;

CREATE FUNCTION public.resolve_survey_invitation(p_token_hash bytea, p_retry_key_hash bytea)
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
      AND (
        NOT i.consumed OR EXISTS (
            SELECT 1 FROM public.responses r
            WHERE r.survey_version_id = i.survey_version_id AND r.retry_key_hash = p_retry_key_hash
        )
      )
$$;

CREATE FUNCTION public.accept_survey_invitation(
    p_token_hash bytea, p_version uuid, p_retry_key_hash bytea, p_payload_hash bytea, p_answers jsonb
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
            UPDATE public.survey_invitations SET consumed = true WHERE token_hash = p_token_hash;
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

REVOKE ALL ON FUNCTION public.survey_invitation_publications(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.issue_survey_invitation(uuid, uuid, bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_survey_invitation(bytea, bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.accept_survey_invitation(bytea, uuid, bytea, bytea, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.survey_invitation_publications(uuid) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.issue_survey_invitation(uuid, uuid, bytea) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.resolve_survey_invitation(bytea, bytea) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.accept_survey_invitation(bytea, uuid, bytea, bytea, jsonb) TO helpinsights_app;
