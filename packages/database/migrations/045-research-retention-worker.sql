CREATE INDEX research_studies_expiry ON public.research_studies (expires_at, id);

-- Both worker queues avoid held rows before taking study locks. The final decision
-- always rechecks the hold after obtaining the same survey locks as hold approval.
CREATE VIEW public.study_retention_held_candidates AS
    SELECT w.study_id FROM public.research_study_waves w
    JOIN public.retention_holds h ON h.survey_id=w.survey_id
    WHERE h.applied_at<=statement_timestamp() AND h.expires_at>statement_timestamp();

CREATE FUNCTION public.study_dispose_due(p_workspace uuid, p_study uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE deadline timestamptz;
BEGIN
    SELECT expires_at INTO deadline FROM public.research_studies WHERE workspace_id=p_workspace AND id=p_study FOR UPDATE;
    IF NOT FOUND THEN
        IF EXISTS(SELECT FROM public.research_study_disposals WHERE workspace_id=p_workspace AND study_id=p_study)
           THEN RETURN '{"outcome":"ok","data":{"disposed":true}}'; END IF;
        RETURN '{"outcome":"missing"}';
    END IF;
    IF deadline>clock_timestamp() THEN RETURN '{"outcome":"not_due"}'; END IF;
    IF public.study_hold_active(p_study) THEN RETURN '{"outcome":"held"}'; END IF;
    INSERT INTO public.research_study_disposals VALUES(p_workspace,p_study) ON CONFLICT DO NOTHING;
    DELETE FROM public.research_studies WHERE workspace_id=p_workspace AND id=p_study;
    DELETE FROM public.research_study_withdrawals WHERE workspace_id=p_workspace AND study_id=p_study;
    RETURN '{"outcome":"ok","data":{"disposed":true}}';
END
$$;

CREATE OR REPLACE FUNCTION public.study_dispose(p_proof bytea,p_workspace uuid,p_study uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
    IF NOT public.study_access(p_proof,p_workspace) THEN RETURN '{"outcome":"forbidden"}'; END IF;
    RETURN public.study_dispose_due(p_workspace,p_study);
END
$$;

CREATE FUNCTION public.study_dispose_next_expired() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE candidate record;
BEGIN
    SELECT s.id,s.workspace_id INTO candidate FROM public.research_studies s
        WHERE s.expires_at<=statement_timestamp()
          AND NOT EXISTS(SELECT FROM public.study_retention_held_candidates h WHERE h.study_id=s.id)
        ORDER BY s.expires_at,s.id LIMIT 1 FOR UPDATE OF s SKIP LOCKED;
    IF NOT FOUND THEN RETURN 0; END IF;
    RETURN CASE WHEN public.study_dispose_due(candidate.workspace_id,candidate.id)->>'outcome'='ok' THEN 1 ELSE 0 END;
END
$$;

CREATE FUNCTION public.study_purge_next_withdrawn() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE candidate record;
BEGIN
    SELECT s.id,s.workspace_id INTO candidate FROM public.research_study_withdrawals w
        JOIN public.research_study_participants p ON p.study_id=w.study_id AND p.code_digest=w.code_digest
        JOIN public.research_studies s ON s.id=w.study_id AND s.workspace_id=w.workspace_id
        WHERE NOT EXISTS(SELECT FROM public.study_retention_held_candidates h WHERE h.study_id=s.id)
        ORDER BY s.id LIMIT 1 FOR UPDATE OF s SKIP LOCKED;
    IF NOT FOUND THEN RETURN 0; END IF;
    RETURN public.study_purge_withdrawn(candidate.workspace_id,candidate.id,25);
END
$$;

REVOKE ALL ON public.study_retention_held_candidates FROM PUBLIC;
REVOKE ALL ON FUNCTION public.study_dispose_due(uuid,uuid),public.study_dispose_next_expired(),public.study_purge_next_withdrawn() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.study_dispose_next_expired(),public.study_purge_next_withdrawn() TO helpinsights_exporter;
