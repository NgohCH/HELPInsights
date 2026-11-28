CREATE TABLE public.public_creator_approvals (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    issuer text COLLATE "C" NOT NULL CHECK (issuer ~ '^[!-~]{1,255}$'),
    subject text COLLATE "C" NOT NULL CHECK (subject ~ '^[!-~]{1,255}$'),
    user_id uuid NOT NULL REFERENCES public.users(id),
    workspace_id uuid NOT NULL REFERENCES public.workspaces(id),
    approved_by uuid NOT NULL REFERENCES public.users(id),
    approved_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    revoked_by uuid REFERENCES public.users(id),
    revoked_at timestamptz,
    CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
    CHECK (revoked_at IS NULL OR revoked_at >= approved_at)
);

CREATE UNIQUE INDEX one_active_public_creator_approval
    ON public.public_creator_approvals (issuer, subject) WHERE revoked_at IS NULL;

CREATE FUNCTION public.check_public_creator_approval_change()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.revoked_at IS NULL AND NEW.approved_at <= statement_timestamp()
            AND EXISTS (SELECT 1 FROM public.system_administrators WHERE user_id = NEW.approved_by)
            AND EXISTS (
                SELECT 1 FROM public.workspace_memberships m
                WHERE m.user_id = NEW.user_id AND m.workspace_id = NEW.workspace_id
                  AND m.role IN ('owner', 'editor')
            ) THEN RETURN NEW;
        END IF;
    ELSIF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
        AND (NEW.id, NEW.issuer, NEW.subject, NEW.user_id, NEW.workspace_id, NEW.approved_by, NEW.approved_at)
          = (OLD.id, OLD.issuer, OLD.subject, OLD.user_id, OLD.workspace_id, OLD.approved_by, OLD.approved_at)
        AND EXISTS (
            SELECT 1 FROM public.system_administrators WHERE user_id = NEW.revoked_by
        ) THEN RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Public creator approval requires an administrator, workspace authoring authority and a new grant to reapprove'
        USING ERRCODE = '42501';
END
$$;
CREATE TRIGGER check_public_creator_approval_change
    BEFORE INSERT OR UPDATE ON public.public_creator_approvals
    FOR EACH ROW EXECUTE FUNCTION public.check_public_creator_approval_change();
REVOKE ALL ON FUNCTION public.check_public_creator_approval_change() FROM PUBLIC;

CREATE TABLE public.public_creator_sessions (
    token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
    approval_id uuid NOT NULL REFERENCES public.public_creator_approvals(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz
);
CREATE INDEX public_creator_sessions_approval ON public.public_creator_sessions (approval_id);

ALTER TABLE public.public_creator_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.public_creator_sessions ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.issue_public_creator_session(p_issuer text, p_subject text, p_token_hash bytea)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    WITH issued AS (
        INSERT INTO public.public_creator_sessions (token_hash, approval_id, expires_at)
        SELECT p_token_hash, a.id, now() + interval '30 minutes'
        FROM public.public_creator_approvals a
        JOIN public.workspace_memberships m ON m.workspace_id = a.workspace_id AND m.user_id = a.user_id
        WHERE a.issuer = p_issuer AND a.subject = p_subject AND a.revoked_at IS NULL
          AND m.role IN ('owner', 'editor')
        RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM issued)
$$;

CREATE FUNCTION public.revoke_public_creator_session(p_token_hash bytea)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    UPDATE public.public_creator_sessions SET revoked_at = now()
    WHERE token_hash = p_token_hash AND revoked_at IS NULL
$$;

CREATE FUNCTION public.resolve_public_creator_session(p_token_hash bytea, p_issuer text)
RETURNS TABLE (id uuid, display_name text, workspace_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
    SELECT u.id, u.display_name, a.workspace_id
    FROM public.public_creator_sessions s
    JOIN public.public_creator_approvals a ON a.id = s.approval_id
    JOIN public.users u ON u.id = a.user_id
    JOIN public.workspace_memberships m ON m.workspace_id = a.workspace_id AND m.user_id = a.user_id
    WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL AND s.expires_at > now()
      AND a.issuer = p_issuer AND a.revoked_at IS NULL AND m.role IN ('owner', 'editor')
$$;

CREATE FUNCTION public.is_university_browser_session(p_token_hash bytea)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.resolve_session(p_token_hash)
        JOIN public.sessions s ON s.token_hash = p_token_hash AND s.institutional_issuer IS NOT NULL
    )
$$;

REVOKE ALL ON FUNCTION public.issue_public_creator_session(text, text, bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.revoke_public_creator_session(bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_public_creator_session(bytea, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_university_browser_session(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.issue_public_creator_session(text, text, bytea) TO helpinsights_identity;
GRANT EXECUTE ON FUNCTION public.revoke_public_creator_session(bytea) TO helpinsights_identity;
GRANT EXECUTE ON FUNCTION public.resolve_public_creator_session(bytea, text) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.is_university_browser_session(bytea) TO helpinsights_app;

-- An approval scopes the actor to one workspace, including when their University actor
-- has memberships in other workspaces. Other session kinds keep their existing policies.
CREATE POLICY public_creator_workspace_scope ON public.workspace_memberships
    AS RESTRICTIVE FOR SELECT TO helpinsights_app
    USING (
        nullif(current_setting('helpinsights.public_creator_workspace', true), '') IS NULL
        OR workspace_id = nullif(current_setting('helpinsights.public_creator_workspace', true), '')::uuid
    );

CREATE FUNCTION public.is_ordinary_creator_survey(p_survey uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
    SELECT NOT EXISTS (
        SELECT 1
        FROM public.survey_versions v
        JOIN public.distributions d ON d.survey_version_id = v.id
        LEFT JOIN public.research_consent_versions c ON c.survey_version_id = v.id
        WHERE v.survey_id = p_survey AND (d.eligibility_mode <> 'open' OR c.id IS NOT NULL)
    )
$$;
REVOKE ALL ON FUNCTION public.is_ordinary_creator_survey(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_ordinary_creator_survey(uuid) TO helpinsights_app;

CREATE POLICY public_creator_ordinary_surveys ON public.surveys
    AS RESTRICTIVE FOR ALL TO helpinsights_app
    USING (
        nullif(current_setting('helpinsights.public_creator_workspace', true), '') IS NULL
        OR public.is_ordinary_creator_survey(id)
    );

CREATE FUNCTION public.public_creator_may_copy_template(p_proof bytea, p_issuer text, p_workspace uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.resolve_public_creator_session(p_proof, p_issuer) actor
        JOIN public.creator_tool_settings setting ON setting.tool = 'template-copy'
        WHERE actor.workspace_id = p_workspace AND (
          setting.mode = 'all'
          OR (setting.mode = 'approved' AND EXISTS (
              SELECT 1 FROM public.creator_tool_grants g
              WHERE g.tool = setting.tool AND g.workspace_id = p_workspace AND (
                  (g.subject_type = 'user' AND g.subject_id = actor.id)
                  OR (g.subject_type = 'group' AND EXISTS (
                      SELECT 1 FROM public.approved_identity_group_members m
                      JOIN public.approved_identity_groups g2 ON g2.id = m.group_id
                      WHERE m.group_id = g.subject_id AND m.user_id = actor.id AND g2.entra_issuer IS NULL
                  ))
              )
          ))
        )
    )
$$;
REVOKE ALL ON FUNCTION public.public_creator_may_copy_template(bytea, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_creator_may_copy_template(bytea, text, uuid) TO helpinsights_app;
