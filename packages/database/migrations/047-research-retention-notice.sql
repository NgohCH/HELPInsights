ALTER TABLE public.research_studies ADD COLUMN notice_days integer CHECK (notice_days > 0);

-- Existing studies receive the currently approved advance interval. New studies
-- freeze that interval at creation so later policy edits cannot retract a notice.
UPDATE public.research_studies s SET notice_days=p.notice_days
FROM public.retention_policies p
WHERE s.workspace_id=p.workspace_id AND s.config->>'retentionPolicyId'=p.id::text;

CREATE FUNCTION public.stamp_study_notice_interval() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    SELECT p.notice_days INTO NEW.notice_days FROM public.retention_policies p
    WHERE p.workspace_id=NEW.workspace_id AND p.id::text=NEW.config->>'retentionPolicyId';
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.stamp_study_notice_interval() FROM PUBLIC;
CREATE TRIGGER stamp_study_notice_interval BEFORE INSERT ON public.research_studies
    FOR EACH ROW EXECUTE FUNCTION public.stamp_study_notice_interval();

CREATE OR REPLACE FUNCTION public.study_list(p_proof bytea, p_workspace uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT CASE WHEN NOT public.study_access(p_proof,p_workspace) THEN '{"outcome":"forbidden"}'::jsonb
        ELSE jsonb_build_object('outcome','ok','data',jsonb_build_object('items',COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id',id,'workspaceId',workspace_id,'title',config->>'title',
                'expiresAt',expires_at,'noticeDue',notice_days IS NOT NULL AND statement_timestamp() >=
                expires_at - notice_days * interval '24 hours' AND statement_timestamp() < expires_at)
                ORDER BY created_at DESC,id) FROM public.research_studies WHERE workspace_id=p_workspace
        ),'[]'::jsonb))) END
$$;
