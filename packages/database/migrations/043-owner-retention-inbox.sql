ALTER TABLE public.owner_retention_notices ADD COLUMN workspace_id uuid;
UPDATE public.owner_retention_notices n SET workspace_id = s.workspace_id
FROM public.surveys s WHERE s.id = n.survey_id;
ALTER TABLE public.owner_retention_notices ALTER COLUMN workspace_id SET NOT NULL;

-- Replace the existing workspace catalogue index with an equivalent unique key
-- so that notices cannot point to a workspace other than their survey's.
ALTER TABLE public.surveys ADD CONSTRAINT surveys_workspace_survey UNIQUE (workspace_id, id);
DROP INDEX public.surveys_workspace;
ALTER TABLE public.owner_retention_notices ADD CONSTRAINT notice_workspace_survey_fk
    FOREIGN KEY (workspace_id, survey_id) REFERENCES public.surveys (workspace_id, id)
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE public.owner_retention_notices DROP CONSTRAINT owner_retention_notices_survey_id_fkey;

CREATE FUNCTION public.set_retention_notice_workspace()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    SELECT workspace_id INTO STRICT NEW.workspace_id FROM public.surveys WHERE id = NEW.survey_id;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.set_retention_notice_workspace() FROM PUBLIC, helpinsights_app;
CREATE TRIGGER set_retention_notice_workspace BEFORE INSERT ON public.owner_retention_notices
    FOR EACH ROW EXECUTE FUNCTION public.set_retention_notice_workspace();

CREATE INDEX owner_notices_workspace_expiry ON public.owner_retention_notices (workspace_id, expiry_at, survey_id)
    INCLUDE (due_at);

CREATE FUNCTION public.list_due_owner_retention_notices(p_workspace uuid, p_cursor uuid)
RETURNS TABLE (id uuid, title text, expiry_at timestamptz, protected_until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
    WITH page_start(expiry, survey) AS (
        SELECT '-infinity'::timestamptz, '00000000-0000-0000-0000-000000000000'::uuid WHERE p_cursor IS NULL
        UNION ALL
        SELECT n.expiry_at, n.survey_id FROM public.owner_retention_notices n
        WHERE n.workspace_id = p_workspace AND n.survey_id = p_cursor
    )
    SELECT n.survey_id, s.title, n.expiry_at, (v.notice->>'protectedUntil')::timestamptz
    FROM public.owner_retention_notices n
    JOIN public.surveys s ON s.workspace_id = n.workspace_id AND s.id = n.survey_id
    CROSS JOIN LATERAL (SELECT public.read_owner_retention_notice(n.survey_id) AS notice OFFSET 0) v
    WHERE n.workspace_id = p_workspace AND n.expiry_at > statement_timestamp() AND n.due_at <= statement_timestamp()
        AND (n.expiry_at, n.survey_id) > (SELECT expiry, survey FROM page_start)
        AND EXISTS (SELECT FROM public.workspace_memberships m WHERE m.workspace_id = p_workspace
            AND m.user_id = nullif(current_setting('helpinsights.actor_id', true), '')::uuid AND m.role = 'owner')
        AND (nullif(current_setting('helpinsights.public_creator_workspace', true), '') IS NULL
            OR p_workspace = nullif(current_setting('helpinsights.public_creator_workspace', true), '')::uuid)
        AND v.notice IS NOT NULL
    ORDER BY n.expiry_at, n.survey_id LIMIT 11
$$;
REVOKE ALL ON FUNCTION public.list_due_owner_retention_notices(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_due_owner_retention_notices(uuid,uuid) TO helpinsights_app;
