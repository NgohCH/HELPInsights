ALTER TABLE public.retention_policies ADD COLUMN notice_days integer
    CHECK (notice_days BETWEEN 1 AND days_after_close);

CREATE TABLE public.owner_retention_notices (
    survey_id uuid PRIMARY KEY REFERENCES public.surveys (id) ON DELETE CASCADE,
    due_at timestamptz NOT NULL CHECK (isfinite(due_at)),
    expiry_at timestamptz NOT NULL CHECK (isfinite(expiry_at) AND due_at < expiry_at)
);

ALTER TABLE public.owner_retention_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.owner_retention_notices FROM PUBLIC, helpinsights_app;

-- Both timestamps come from one policy read even if a policy changes during closure.
CREATE OR REPLACE FUNCTION public.stamp_survey_retention_deadline()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_days integer;
    v_notice_days integer;
BEGIN
    IF NEW.status = OLD.status THEN RETURN NEW; END IF;
    IF OLD.status = 'closed' OR (NEW.status = 'closed' AND OLD.status <> 'published') THEN
        RAISE EXCEPTION 'Survey retention prevents this status change' USING ERRCODE = '23514';
    END IF;
    IF NEW.status = 'closed' THEN
        SELECT days_after_close, notice_days INTO STRICT v_days, v_notice_days
        FROM public.retention_policies
        WHERE id = NEW.retention_policy_id AND workspace_id = NEW.workspace_id;
        NEW.closed_at := statement_timestamp();
        NEW.expiry_at := NEW.closed_at + make_interval(hours => 24 * v_days);
        IF v_notice_days IS NOT NULL AND NEW.privacy_mode = 'anonymous'
            AND EXISTS (SELECT FROM public.survey_versions v JOIN public.distributions d
                ON d.survey_version_id = v.id WHERE v.survey_id = NEW.id)
            AND public.is_ordinary_creator_survey(NEW.id) THEN
            INSERT INTO public.owner_retention_notices (survey_id, due_at, expiry_at)
            VALUES (NEW.id, NEW.expiry_at - make_interval(hours => 24 * v_notice_days), NEW.expiry_at)
            ON CONFLICT (survey_id) DO NOTHING;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.stamp_survey_retention_deadline() FROM PUBLIC, helpinsights_app;

CREATE FUNCTION public.read_owner_retention_notice(p_survey uuid)
RETURNS jsonb LANGUAGE sql STABLE STRICT SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT jsonb_build_object('expiryAt', n.expiry_at, 'protectedUntil', d.protected_until)
    FROM public.owner_retention_notices n
    JOIN public.surveys s ON s.id = n.survey_id AND s.status = 'closed' AND s.expiry_at = n.expiry_at
    JOIN public.workspace_memberships m ON m.workspace_id = s.workspace_id AND m.role = 'owner'
    CROSS JOIN LATERAL public.retention_disposition(s.id, statement_timestamp()) d
    WHERE n.survey_id = p_survey AND m.user_id = nullif(current_setting('helpinsights.actor_id', true), '')::uuid
        AND (nullif(current_setting('helpinsights.public_creator_workspace', true), '') IS NULL
             OR s.workspace_id = nullif(current_setting('helpinsights.public_creator_workspace', true), '')::uuid)
        AND n.due_at <= statement_timestamp() AND statement_timestamp() < n.expiry_at
        AND public.is_ordinary_creator_survey(s.id)
$$;
REVOKE ALL ON FUNCTION public.read_owner_retention_notice(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.read_owner_retention_notice(uuid) TO helpinsights_app;
