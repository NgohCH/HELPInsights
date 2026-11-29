CREATE TABLE public.publication_response_caps (
    survey_version_id uuid PRIMARY KEY REFERENCES public.distributions (survey_version_id) ON DELETE CASCADE,
    response_limit integer NOT NULL CHECK (response_limit BETWEEN 1 AND 10000),
    accepted_count integer NOT NULL DEFAULT 0,
    CHECK (accepted_count BETWEEN 0 AND response_limit)
);

ALTER TABLE public.publication_response_caps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.publication_response_caps FROM PUBLIC, helpinsights_app;

CREATE FUNCTION public.register_capped_publication(p_token_hash bytea, p_version uuid, p_limit integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_public_workspace uuid := nullif(current_setting('helpinsights.public_creator_workspace', true), '')::uuid;
BEGIN
    IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 10000 THEN RETURN false; END IF;

    PERFORM 1
    FROM public.survey_versions v
    JOIN public.surveys s ON s.id = v.survey_id
    JOIN public.workspace_memberships m ON m.workspace_id = s.workspace_id
    WHERE v.id = p_version AND v.published_at = transaction_timestamp()
      AND s.status IN ('draft', 'published') AND s.privacy_mode = 'anonymous'
      AND m.user_id = nullif(current_setting('helpinsights.actor_id', true), '')::uuid
      AND m.role IN ('owner', 'editor')
      AND (v_public_workspace IS NULL OR (
          s.workspace_id = v_public_workspace AND public.is_ordinary_creator_survey(s.id)
      ))
    FOR UPDATE OF s FOR SHARE OF m;
    IF NOT FOUND OR EXISTS (
        SELECT 1 FROM public.research_consent_versions c WHERE c.survey_version_id = p_version
    ) THEN RETURN false; END IF;

    -- Registration creates the distribution, so a published limit cannot be retrofitted or changed.
    INSERT INTO public.distributions (token_hash, survey_version_id, eligibility_mode)
    VALUES (p_token_hash, p_version, 'open')
    ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN false; END IF;

    INSERT INTO public.publication_response_caps (survey_version_id, response_limit)
    VALUES (p_version, p_limit);
    RETURN true;
END
$$;

REVOKE ALL ON FUNCTION public.register_capped_publication(bytea, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_capped_publication(bytea, uuid, integer) TO helpinsights_app;

CREATE OR REPLACE FUNCTION public.accept_response_internal(
    p_token_hash bytea, p_version uuid, p_retry_key_hash bytea, p_payload_hash bytea, p_answers jsonb
)
RETURNS TABLE (outcome text, receipt_id uuid, accepted_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_open_version uuid;
    v_response public.responses%ROWTYPE;
    v_cap public.publication_response_caps%ROWTYPE;
BEGIN
    SELECT v.id INTO v_open_version
    FROM public.distributions d
    JOIN public.survey_versions v ON v.id = d.survey_version_id
    JOIN public.surveys s ON s.id = v.survey_id
    WHERE d.token_hash = p_token_hash AND s.status = 'published'
    FOR SHARE OF s;

    IF v_open_version IS DISTINCT FROM p_version THEN
        RETURN QUERY SELECT 'closed'::text, NULL::uuid, NULL::timestamptz;
        RETURN;
    END IF;

    SELECT c.* INTO v_cap FROM public.publication_response_caps c
    WHERE c.survey_version_id = p_version FOR UPDATE;

    -- Check this key after the publication lock so a committed retry still works when full.
    IF FOUND THEN
        SELECT r.* INTO v_response FROM public.responses r
        WHERE r.survey_version_id = p_version AND r.retry_key_hash = p_retry_key_hash;
        IF NOT FOUND AND v_cap.accepted_count >= v_cap.response_limit THEN
            -- Callers predating capped responses must fail closed instead of mistaking an outcome for a receipt.
            RAISE SQLSTATE 'P0401' USING MESSAGE = 'Public survey response limit reached';
        END IF;
    END IF;

    IF v_response.id IS NULL THEN
        INSERT INTO public.responses AS r (survey_version_id, retry_key_hash, payload_hash, answers)
        VALUES (p_version, p_retry_key_hash, p_payload_hash, p_answers)
        ON CONFLICT (survey_version_id, retry_key_hash) DO NOTHING
        RETURNING r.* INTO v_response;

        IF FOUND THEN
            IF v_cap.survey_version_id IS NOT NULL THEN
                UPDATE public.publication_response_caps SET accepted_count = accepted_count + 1
                WHERE survey_version_id = p_version;
            END IF;
            RETURN QUERY SELECT 'accepted'::text, v_response.id, v_response.accepted_at;
            RETURN;
        END IF;

        SELECT r.* INTO STRICT v_response FROM public.responses r
        WHERE r.survey_version_id = p_version AND r.retry_key_hash = p_retry_key_hash;
    END IF;

    IF v_response.payload_hash = p_payload_hash AND v_response.answers = p_answers THEN
        RETURN QUERY SELECT 'retry'::text, v_response.id, v_response.accepted_at;
    ELSE
        RETURN QUERY SELECT 'conflict'::text, NULL::uuid, NULL::timestamptz;
    END IF;
END
$$;


CREATE OR REPLACE FUNCTION public.attach_synthetic_research_consent(
    p_proof bytea, p_version uuid, p_study_key text, p_notice text
)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    WITH attached AS (
        INSERT INTO public.research_consent_versions (survey_version_id, study_key, revision, notice)
        SELECT v.id, p_study_key, v.version, p_notice
        FROM public.survey_versions v
        JOIN public.surveys s ON s.id = v.survey_id
        WHERE v.id = p_version AND v.published_at = transaction_timestamp()
          AND NOT EXISTS (
              SELECT 1 FROM public.publication_response_caps c WHERE c.survey_version_id = v.id
          )
          AND EXISTS (SELECT 1 FROM public.resolve_session(p_proof) a WHERE a.id = NULLIF(current_setting('helpinsights.actor_id', true), '')::uuid)
          AND public.creator_tool_allowed(p_proof, s.workspace_id, 'research-consent')
        RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM attached)
$$;
