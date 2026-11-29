-- Each withdrawal advances a study epoch in the same transaction as the withdrawal ledger.
ALTER TABLE public.research_studies ADD COLUMN export_epoch uuid NOT NULL DEFAULT gen_random_uuid();
CREATE TABLE public.research_export_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), study_id uuid NOT NULL REFERENCES public.research_studies(id) ON DELETE CASCADE,
    requested_by uuid NOT NULL REFERENCES public.users(id), epoch uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(), expires_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','completed','failed','too_large','expired','invalidated')),
    sealed bytea, CHECK ((sealed IS NOT NULL)=(status='completed'))
);
ALTER TABLE public.research_export_jobs ENABLE ROW LEVEL SECURITY;
CREATE UNIQUE INDEX research_export_pending ON public.research_export_jobs(study_id,requested_by,epoch) WHERE status='queued';
CREATE INDEX research_export_queue ON public.research_export_jobs(created_at,id) WHERE status='queued';
CREATE INDEX research_export_cleanup ON public.research_export_jobs(expires_at,id) WHERE status IN ('queued','completed');
CREATE INDEX research_export_study ON public.research_export_jobs(study_id);
CREATE FUNCTION public.research_export_withdrawal_epoch() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
BEGIN
    UPDATE public.research_studies SET export_epoch=gen_random_uuid() WHERE id=NEW.study_id AND workspace_id=NEW.workspace_id;
    RETURN NEW;
END $$;
CREATE TRIGGER research_export_withdrawal AFTER INSERT ON public.research_study_withdrawals
    FOR EACH ROW EXECUTE FUNCTION public.research_export_withdrawal_epoch();

-- Reconciliation is offline. Restored jobs must never become downloadable even when the ledger batch is empty.
ALTER FUNCTION public.study_reconcile_tombstones(uuid,jsonb) RENAME TO study_reconcile_before_export_jobs;
CREATE FUNCTION public.study_reconcile_tombstones(p_workspace uuid,p_batch jsonb) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE count_entries integer;
BEGIN
    count_entries:=public.study_reconcile_before_export_jobs(p_workspace,p_batch);
    UPDATE public.research_export_jobs j SET status='invalidated',sealed=NULL FROM public.research_studies s
        WHERE s.workspace_id=p_workspace AND s.id=j.study_id AND j.status IN ('queued','completed');
    RETURN count_entries;
END $$;

CREATE FUNCTION public.study_export_queue(p_proof bytea,p_workspace uuid,p_study uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE s public.research_studies; j public.research_export_jobs; actor uuid;
BEGIN
    IF NOT public.study_access(p_proof,p_workspace) THEN RETURN '{"outcome":"forbidden"}'; END IF;
    SELECT * INTO s FROM public.research_studies WHERE id=p_study AND workspace_id=p_workspace FOR SHARE;
    IF NOT FOUND THEN RETURN '{"outcome":"missing"}'; END IF;
    IF s.expires_at<=clock_timestamp() THEN RETURN '{"outcome":"expired"}'; END IF;
    SELECT id INTO STRICT actor FROM public.resolve_session(p_proof);
    UPDATE public.research_export_jobs SET status='expired' WHERE study_id=p_study AND requested_by=actor
        AND epoch=s.export_epoch AND status='queued' AND expires_at<=clock_timestamp();
    INSERT INTO public.research_export_jobs(study_id,requested_by,epoch,expires_at)
        VALUES(s.id,actor,s.export_epoch,least(s.expires_at,clock_timestamp()+interval '15 minutes'))
        ON CONFLICT(study_id,requested_by,epoch) WHERE status='queued' DO UPDATE SET epoch=EXCLUDED.epoch RETURNING * INTO j;
    RETURN jsonb_build_object('outcome','ok','id',j.id,'status',j.status,'expiresAt',j.expires_at);
END $$;

CREATE FUNCTION public.study_export_job_read(p_proof bytea,p_workspace uuid,p_study uuid,p_job uuid,p_download boolean)
RETURNS TABLE(outcome text,status text,expires_at timestamptz,sealed bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE s public.research_studies; j public.research_export_jobs; actor uuid;
BEGIN
    IF NOT public.study_access(p_proof,p_workspace) THEN outcome:='forbidden'; RETURN NEXT; RETURN; END IF;
    SELECT * INTO s FROM public.research_studies WHERE id=p_study AND workspace_id=p_workspace FOR SHARE;
    SELECT id INTO actor FROM public.resolve_session(p_proof);
    SELECT x.* INTO j FROM public.research_export_jobs x WHERE x.id=p_job AND x.study_id=s.id AND x.requested_by=actor FOR SHARE;
    IF NOT FOUND THEN outcome:='missing'; RETURN NEXT; RETURN; END IF;
    outcome:='ok'; expires_at:=j.expires_at;
    status:=CASE WHEN least(j.expires_at,s.expires_at)<=clock_timestamp() THEN 'expired'
        WHEN j.epoch<>s.export_epoch THEN 'invalidated' ELSE j.status END;
    IF p_download AND status='completed' THEN
        INSERT INTO public.research_study_export_audit(study_id,requested_by) VALUES(s.id,actor);
        sealed:=j.sealed;
    END IF;
    RETURN NEXT;
END $$;

CREATE FUNCTION public.study_export_job_cleanup() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
DECLARE changed integer;
BEGIN
    WITH due AS (SELECT j.id,CASE WHEN j.epoch<>s.export_epoch THEN 'invalidated' ELSE 'expired' END AS reason
        FROM public.research_export_jobs j JOIN public.research_studies s ON s.id=j.study_id
        WHERE j.status IN ('queued','completed') AND (least(s.expires_at,j.expires_at)<=clock_timestamp() OR j.epoch<>s.export_epoch)
        ORDER BY j.expires_at,j.id LIMIT 25 FOR UPDATE OF j SKIP LOCKED)
    UPDATE public.research_export_jobs j SET status=due.reason,sealed=NULL FROM due WHERE j.id=due.id;
    GET DIAGNOSTICS changed=ROW_COUNT; RETURN changed;
END $$;

-- Caller locks the study before invoking this shared bounded snapshot.
CREATE FUNCTION public.study_export_snapshot(study public.research_studies) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE row_limit integer; row_count integer; records jsonb;
BEGIN
    row_limit := least(10000,250000/(4+jsonb_array_length(study.config->'items')+jsonb_array_length(study.config->'scales')));
    SELECT count(*) INTO row_count FROM (SELECT 1 FROM public.research_study_exportable_records WHERE study_id=study.id LIMIT row_limit+1) bounded;
    IF row_count>row_limit THEN RETURN '{"outcome":"too_large"}'; END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('participantKey',r.participant_key,'wave',r.wave,'answers',r.answers)
        ORDER BY r.participant_key,r.wave),'[]'::jsonb) INTO records FROM public.research_study_exportable_records r WHERE r.study_id=study.id;
    RETURN jsonb_build_object('outcome','ok','data',jsonb_build_object('study',public.study_metadata(study),'records',records));
END $$;

CREATE OR REPLACE FUNCTION public.study_export(p_proof bytea, p_workspace uuid, p_study uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE study public.research_studies; snapshot jsonb;
BEGIN
    IF NOT public.study_access(p_proof,p_workspace) THEN RETURN '{"outcome":"forbidden"}'; END IF;
    -- Record changes and withdrawal take the same study row FOR UPDATE.
    SELECT * INTO study FROM public.research_studies WHERE id=p_study AND workspace_id=p_workspace FOR SHARE;
    IF NOT FOUND THEN RETURN '{"outcome":"missing"}'; END IF;
    IF study.expires_at<=clock_timestamp() THEN RETURN '{"outcome":"expired"}'; END IF;
    snapshot:=public.study_export_snapshot(study);
    IF snapshot->>'outcome'='ok' THEN
        INSERT INTO public.research_study_export_audit(study_id,requested_by) SELECT p_study,id FROM public.resolve_session(p_proof);
    END IF;
    RETURN snapshot;
END $$;

CREATE FUNCTION public.study_export_job_claim() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
DECLARE sid uuid; jid uuid; s public.research_studies; j public.research_export_jobs; snapshot jsonb;
BEGIN
    SELECT st.id,job.id INTO sid,jid FROM public.research_export_jobs job JOIN public.research_studies st ON st.id=job.study_id
        WHERE job.status='queued' ORDER BY job.created_at,job.id LIMIT 1 FOR SHARE OF st SKIP LOCKED;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT * INTO s FROM public.research_studies WHERE id=sid;
    SELECT * INTO j FROM public.research_export_jobs WHERE id=jid AND status='queued' FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF least(s.expires_at,j.expires_at)<=clock_timestamp() OR s.export_epoch<>j.epoch
        OR NOT public.study_link_allowed(j.requested_by,s.workspace_id) THEN
        UPDATE public.research_export_jobs SET status='invalidated' WHERE id=j.id; RETURN NULL;
    END IF;
    snapshot:=public.study_export_snapshot(s);
    IF snapshot->>'outcome'='too_large' THEN
        UPDATE public.research_export_jobs SET status='too_large' WHERE id=j.id; RETURN NULL;
    END IF;
    RETURN (snapshot->'data') || jsonb_build_object('jobId',j.id);
END $$;
CREATE FUNCTION public.study_export_job_finish(p_job uuid,p_archive bytea) RETURNS void LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
    UPDATE public.research_export_jobs SET status=CASE WHEN p_archive IS NULL THEN 'failed'
        WHEN expires_at<=statement_timestamp() THEN 'expired' ELSE 'completed' END,
        sealed=CASE WHEN expires_at>statement_timestamp() THEN p_archive END WHERE id=p_job AND status='queued'
$$;

REVOKE ALL ON public.research_export_jobs FROM PUBLIC,helpinsights_app,helpinsights_exporter;
REVOKE ALL ON FUNCTION public.study_export_snapshot(public.research_studies), public.study_reconcile_tombstones(uuid,jsonb),public.research_export_withdrawal_epoch(),
    public.study_export_queue(bytea,uuid,uuid),public.study_export_job_read(bytea,uuid,uuid,uuid,boolean),
    public.study_export_job_cleanup(),public.study_export_job_claim(),public.study_export_job_finish(uuid,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.study_export_queue(bytea,uuid,uuid),public.study_export_job_read(bytea,uuid,uuid,uuid,boolean) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.study_export_job_cleanup(),public.study_export_job_claim(),public.study_export_job_finish(uuid,bytea) TO helpinsights_exporter;
