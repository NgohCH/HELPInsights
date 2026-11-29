ALTER TABLE public.creator_tool_settings DROP CONSTRAINT creator_tool_settings_tool_check;
ALTER TABLE public.creator_tool_settings ADD CONSTRAINT creator_tool_settings_tool_check
    CHECK (tool IN ('template-copy', 'research-consent', 'response-limit', 'research-studies'));
ALTER TABLE public.creator_tool_settings DROP CONSTRAINT research_tools_require_university;
ALTER TABLE public.creator_tool_settings ADD CONSTRAINT research_tools_require_university
    CHECK (tool NOT IN ('research-consent', 'research-studies') OR mode <> 'all');
INSERT INTO public.creator_tool_settings(tool, mode) VALUES ('research-studies', 'off');

CREATE TABLE public.research_studies (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES public.workspaces(id),
    config jsonb NOT NULL,
    digest_salt uuid NOT NULL DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    expires_at timestamptz NOT NULL CHECK (isfinite(expires_at) AND expires_at > created_at)
);
CREATE INDEX research_studies_workspace ON public.research_studies(workspace_id, created_at, id);

-- Keep immutable provenance even after an ordinary survey follows its own disposal policy.
CREATE TABLE public.research_study_waves (
    study_id uuid NOT NULL REFERENCES public.research_studies(id) ON DELETE CASCADE,
    wave integer NOT NULL CHECK (wave > 0),
    survey_id uuid NOT NULL,
    survey_version_id uuid NOT NULL,
    version_hash text NOT NULL,
    item_types jsonb NOT NULL,
    PRIMARY KEY (study_id, wave)
);
CREATE TABLE public.research_study_participants (
    study_id uuid NOT NULL REFERENCES public.research_studies(id) ON DELETE CASCADE,
    code_digest bytea NOT NULL CHECK (octet_length(code_digest)=32),
    participant_key uuid NOT NULL DEFAULT gen_random_uuid(),
    PRIMARY KEY (study_id, code_digest),
    UNIQUE (study_id, participant_key)
);
CREATE TABLE public.research_study_records (
    study_id uuid NOT NULL,
    participant_key uuid NOT NULL,
    wave integer NOT NULL,
    answers jsonb NOT NULL,
    PRIMARY KEY (study_id, participant_key, wave),
    FOREIGN KEY (study_id, participant_key) REFERENCES public.research_study_participants(study_id, participant_key) ON DELETE CASCADE,
    FOREIGN KEY (study_id, wave) REFERENCES public.research_study_waves(study_id, wave) ON DELETE CASCADE
);
CREATE TABLE public.research_study_withdrawals (
    workspace_id uuid NOT NULL,
    study_id uuid NOT NULL,
    code_digest bytea NOT NULL CHECK (octet_length(code_digest)=32),
    PRIMARY KEY (workspace_id, study_id, code_digest)
);
CREATE TABLE public.research_study_disposals (
    workspace_id uuid NOT NULL,
    study_id uuid NOT NULL,
    PRIMARY KEY (workspace_id, study_id)
);
ALTER TABLE public.research_studies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.research_study_waves ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.research_study_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.research_study_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.research_study_withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.research_study_disposals ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.study_access(p_proof bytea, p_workspace uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT EXISTS (SELECT FROM public.sessions s WHERE s.token_hash=p_proof AND s.institutional_issuer IS NOT NULL)
       AND public.creator_tool_allowed(p_proof,p_workspace,'research-studies')
$$;

CREATE FUNCTION public.study_metadata(s public.research_studies) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT s.config || jsonb_build_object('id',s.id,'workspaceId',s.workspace_id,'createdAt',s.created_at,'expiresAt',s.expires_at,
        'waveVersionHashes',COALESCE((SELECT jsonb_object_agg(w.wave,w.version_hash) FROM public.research_study_waves w WHERE w.study_id=s.id),'{}'::jsonb))
$$;

CREATE FUNCTION public.study_list(p_proof bytea, p_workspace uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT CASE WHEN NOT public.study_access(p_proof,p_workspace) THEN '{"outcome":"forbidden"}'::jsonb
        ELSE jsonb_build_object('outcome','ok','data',jsonb_build_object('items',COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id',id,'workspaceId',workspace_id,'title',config->>'title','expiresAt',expires_at)
                ORDER BY created_at DESC,id) FROM public.research_studies WHERE workspace_id=p_workspace
        ),'[]'::jsonb))) END
$$;

CREATE FUNCTION public.study_read(p_proof bytea, p_workspace uuid, p_study uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT CASE WHEN NOT public.study_access(p_proof,p_workspace) THEN '{"outcome":"forbidden"}'::jsonb ELSE
        COALESCE((SELECT jsonb_build_object('outcome','ok','data',public.study_metadata(s)) FROM public.research_studies s
            WHERE s.id=p_study AND s.workspace_id=p_workspace),'{"outcome":"missing"}'::jsonb) END
$$;

CREATE FUNCTION public.study_version_pin(p_workspace uuid,p_version uuid)
RETURNS TABLE(survey_id uuid,id uuid,definition jsonb,hash text)
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT s.id,v.id,v.definition,v.hash FROM public.survey_versions v JOIN public.surveys s ON s.id=v.survey_id
    JOIN public.distributions d ON d.survey_version_id=v.id AND d.eligibility_mode='open'
    WHERE s.workspace_id=p_workspace AND s.status='published' AND v.id=p_version
      AND NOT EXISTS(SELECT FROM public.publication_response_caps c WHERE c.survey_version_id=v.id)
      AND NOT EXISTS(SELECT FROM public.research_consent_versions c WHERE c.survey_version_id=v.id)
$$;

CREATE FUNCTION public.study_instrument_questions(p_definition jsonb) RETURNS TABLE(code text,label text,type text,question_order bigint[])
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
    SELECT question->>'code',question->>'title',question->>'type',ARRAY[page_index,question_index]
    FROM jsonb_array_elements(p_definition->'pages') WITH ORDINALITY page(data,page_index),
        jsonb_array_elements(page.data->'questions') WITH ORDINALITY q(question,question_index)
    WHERE question->>'type' IN ('number','nps','rating') AND NOT (question ?| ARRAY['visibleWhen','titleAnswerSourceId'])
$$;

CREATE FUNCTION public.study_instrument(p_proof bytea,p_workspace uuid,p_version uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT CASE WHEN NOT public.study_access(p_proof,p_workspace) THEN '{"outcome":"forbidden"}'::jsonb ELSE
        COALESCE((SELECT jsonb_build_object('outcome','ok','data',jsonb_build_object('items',COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code',code,'label',label,'type',type) ORDER BY question_order)
            FROM public.study_instrument_questions(pin.definition)
        ),'[]'::jsonb))) FROM public.study_version_pin(p_workspace,p_version) pin),'{"outcome":"missing"}'::jsonb) END
$$;

CREATE FUNCTION public.study_create(p_proof bytea, p_workspace uuid, p_config jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    policy_days integer;
    retention_days integer;
    study public.research_studies;
    wave_entry jsonb;
    pin record;
    item_types jsonb;
    item_count integer;
BEGIN
    IF NOT public.study_access(p_proof,p_workspace) THEN RETURN '{"outcome":"forbidden"}'; END IF;
    IF jsonb_typeof(p_config) IS DISTINCT FROM 'object' OR NOT (p_config ?& ARRAY['title','clearanceReference','retentionPolicyId','retentionDays','assignmentSeed','arms','items','scales','waves'])
       OR p_config - ARRAY['title','clearanceReference','consentVersionReference','instrumentRightsReference','retentionPolicyId','retentionDays','assignmentSeed','arms','items','scales','waves'] <> '{}'
       OR jsonb_typeof(p_config->'title') IS DISTINCT FROM 'string' OR jsonb_typeof(p_config->'clearanceReference') IS DISTINCT FROM 'string'
       OR EXISTS (SELECT FROM unnest(ARRAY['consentVersionReference','instrumentRightsReference']) field
            WHERE p_config ? field AND (jsonb_typeof(p_config->field) IS DISTINCT FROM 'string' OR length(btrim(p_config->>field)) NOT BETWEEN 1 AND 120))
       OR length(btrim(p_config->>'title')) NOT BETWEEN 1 AND 200
       OR length(btrim(p_config->>'clearanceReference')) NOT BETWEEN 1 AND 160
       OR jsonb_typeof(p_config->'items') IS DISTINCT FROM 'array' OR jsonb_typeof(p_config->'waves') IS DISTINCT FROM 'array' THEN
        RETURN '{"outcome":"invalid"}';
    END IF;
    SELECT days_after_close INTO policy_days FROM public.retention_policies
        WHERE id=(p_config->>'retentionPolicyId')::uuid AND workspace_id=p_workspace FOR SHARE;
    IF jsonb_typeof(p_config->'retentionDays') IS DISTINCT FROM 'number' THEN RETURN '{"outcome":"invalid"}'; END IF;
    retention_days := (p_config->>'retentionDays')::integer;
    IF policy_days IS NULL OR jsonb_typeof(p_config->'arms') IS DISTINCT FROM 'array' OR jsonb_typeof(p_config->'scales') IS DISTINCT FROM 'array'
       OR jsonb_typeof(p_config->'assignmentSeed') IS DISTINCT FROM 'string' OR retention_days NOT BETWEEN 1 AND policy_days
       OR jsonb_array_length(p_config->'items') NOT BETWEEN 1 AND 128 OR jsonb_array_length(p_config->'waves') NOT BETWEEN 1 AND 100 THEN
        RETURN '{"outcome":"invalid"}';
    END IF;
    item_count := jsonb_array_length(p_config->'items');
    IF (SELECT count(DISTINCT item->>'code') FROM jsonb_array_elements(p_config->'items') item) <> item_count
       OR EXISTS (SELECT FROM jsonb_array_elements(p_config->'items') item WHERE
            jsonb_typeof(item) IS DISTINCT FROM 'object' OR item-ARRAY['code','label','min','max','valueLabels'] <> '{}'::jsonb
            OR jsonb_typeof(item->'label') IS DISTINCT FROM 'string' OR length(btrim(item->>'label')) NOT BETWEEN 1 AND 120 OR
            (item->>'code') !~ '^[a-z][a-z0-9_]{0,63}$' OR jsonb_typeof(item->'min') IS DISTINCT FROM 'number'
            OR jsonb_typeof(item->'max') IS DISTINCT FROM 'number' OR (item->>'min')::numeric >= (item->>'max')::numeric) THEN
        RETURN '{"outcome":"invalid"}';
    END IF;
    -- Domain failures after this insert raise into the handler, rolling the entire creation back.
    INSERT INTO public.research_studies(workspace_id,config,expires_at)
        VALUES(p_workspace,p_config||jsonb_build_object('retentionDays',retention_days),statement_timestamp()+make_interval(days=>retention_days))
        RETURNING * INTO study;
    FOR wave_entry IN SELECT value FROM jsonb_array_elements(p_config->'waves') LOOP
        SELECT * INTO pin FROM public.study_version_pin(p_workspace,(wave_entry->>'surveyVersionId')::uuid);
        IF NOT FOUND THEN RAISE check_violation; END IF;
        SELECT jsonb_object_agg(item->>'code',q.type) INTO item_types FROM jsonb_array_elements(p_config->'items') item
        JOIN public.study_instrument_questions(pin.definition) q ON q.code=item->>'code'
        WHERE q.type='number' OR
            (q.type='rating' AND (item->>'min')::numeric >= 1 AND (item->>'max')::numeric <= 5) OR
            (q.type='nps' AND (item->>'min')::numeric >= 0 AND (item->>'max')::numeric <= 10);
        IF item_types IS NULL OR NOT (item_types ?& ARRAY(SELECT item->>'code' FROM jsonb_array_elements(p_config->'items') item)) THEN
            RAISE check_violation;
        END IF;
        INSERT INTO public.research_study_waves(study_id,wave,survey_id,survey_version_id,version_hash,item_types)
            VALUES(study.id,(wave_entry->>'wave')::integer,pin.survey_id,pin.id,pin.hash,item_types);
    END LOOP;
    RETURN jsonb_build_object('outcome','ok','data',public.study_metadata(study));
EXCEPTION WHEN invalid_text_representation OR check_violation OR unique_violation OR not_null_violation OR numeric_value_out_of_range THEN
    RETURN '{"outcome":"invalid"}';
END
$$;

CREATE FUNCTION public.study_valid_answers(study public.research_studies,p_wave integer,p_answers jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE item_types jsonb; item jsonb; answer jsonb; n numeric;
BEGIN
    SELECT w.item_types INTO item_types FROM public.research_study_waves w WHERE w.study_id=study.id AND w.wave=p_wave;
    IF NOT FOUND OR jsonb_typeof(p_answers) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(p_answers)) <> jsonb_array_length(study.config->'items') THEN RETURN false; END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(study.config->'items') LOOP
        answer := p_answers->(item->>'code');
        IF answer IS NULL OR jsonb_typeof(answer) NOT IN ('number','null') THEN RETURN false; END IF;
        IF jsonb_typeof(answer)='number' THEN
            n := answer::numeric;
            IF n NOT BETWEEN (item->>'min')::numeric AND (item->>'max')::numeric OR
               (item_types->>(item->>'code') IN ('rating','nps') AND n <> trunc(n)) THEN RETURN false; END IF;
        END IF;
    END LOOP;
    RETURN true;
END
$$;

CREATE FUNCTION public.study_store_answers(p_study uuid,alias uuid,p_wave integer,p_answers jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE previous_answers jsonb;
BEGIN
    SELECT answers INTO previous_answers FROM public.research_study_records WHERE study_id=p_study AND participant_key=alias AND wave=p_wave;
    IF FOUND AND previous_answers <> p_answers THEN RETURN '{"outcome":"conflict"}'; END IF;
    IF NOT FOUND THEN
        INSERT INTO public.research_study_records VALUES(p_study,alias,p_wave,p_answers);
    END IF;
    RETURN jsonb_build_object('outcome',CASE WHEN previous_answers IS NULL THEN 'accepted' ELSE 'retry' END,
        'data',jsonb_build_object('participantKey',alias,'wave',p_wave));
END
$$;

-- Study callers first lock their study row. Survey holds use the same survey-row lock
-- when approved, so the physical erasure decision is ordered with a competing hold.
CREATE FUNCTION public.study_hold_active(p_study uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE checked_at timestamptz;
BEGIN
    PERFORM s.id FROM public.surveys s WHERE s.id IN (SELECT w.survey_id FROM public.research_study_waves w WHERE w.study_id=p_study)
        ORDER BY s.id FOR UPDATE;
    checked_at := clock_timestamp();
    RETURN EXISTS(SELECT FROM public.research_study_waves w JOIN public.retention_holds h ON h.survey_id=w.survey_id
        WHERE w.study_id=p_study AND h.applied_at<=checked_at AND h.expires_at>checked_at);
END
$$;

CREATE FUNCTION public.study_purge_withdrawn(p_workspace uuid,p_study uuid,p_limit integer DEFAULT 25) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE removed integer;
BEGIN
    IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Invalid withdrawal purge batch size' USING ERRCODE='22023'; END IF;
    PERFORM 1 FROM public.research_studies WHERE id=p_study AND workspace_id=p_workspace FOR UPDATE;
    IF NOT FOUND OR public.study_hold_active(p_study) THEN RETURN 0; END IF;
    DELETE FROM public.research_study_participants p USING (
        SELECT w.code_digest FROM public.research_study_withdrawals w JOIN public.research_study_participants still_held
            ON still_held.study_id=w.study_id AND still_held.code_digest=w.code_digest
        WHERE w.workspace_id=p_workspace AND w.study_id=p_study ORDER BY w.code_digest LIMIT p_limit
    ) batch WHERE p.study_id=p_study AND p.code_digest=batch.code_digest;
    GET DIAGNOSTICS removed=ROW_COUNT;
    RETURN removed;
END
$$;

-- Serialize a participant's enrollment, observations, withdrawal and study disposal.
-- Separate study rows remain independent; an exported key never identifies the external code.
CREATE FUNCTION public.study_participant_change(p_proof bytea, p_workspace uuid, p_study uuid, p_action text,
    p_code text, p_wave integer, p_answers jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    study public.research_studies;
    scoped_digest bytea;
    alias uuid;
    previously_enrolled boolean;
BEGIN
    IF NOT public.study_access(p_proof,p_workspace) THEN RETURN '{"outcome":"forbidden"}'; END IF;
    SELECT * INTO study FROM public.research_studies WHERE id=p_study AND workspace_id=p_workspace FOR UPDATE;
    IF NOT FOUND THEN RETURN '{"outcome":"missing"}'; END IF;
    IF p_code IS NULL OR p_code COLLATE "C" !~ '^[A-Za-z0-9_-]{32,64}$' THEN RETURN '{"outcome":"invalid"}'; END IF;
    scoped_digest := sha256(uuid_send(study.digest_salt)||convert_to(p_code,'UTF8'));
    IF p_action='withdraw' THEN
        INSERT INTO public.research_study_withdrawals VALUES(p_workspace,p_study,scoped_digest) ON CONFLICT DO NOTHING;
        DELETE FROM public.research_study_links l USING public.research_study_participants p
            WHERE l.study_id=p_study AND p.study_id=l.study_id AND p.participant_key=l.participant_key AND p.code_digest=scoped_digest;
        IF NOT public.study_hold_active(p_study) THEN
            DELETE FROM public.research_study_participants WHERE study_id=p_study AND code_digest=scoped_digest;
        END IF;
        RETURN '{"outcome":"ok","data":{"withdrawn":true}}';
    END IF;
    IF clock_timestamp() >= study.expires_at THEN RETURN '{"outcome":"expired"}'; END IF;
    IF EXISTS(SELECT FROM public.research_study_withdrawals WHERE workspace_id=p_workspace AND study_id=p_study AND code_digest=scoped_digest)
        THEN RETURN '{"outcome":"withdrawn"}'; END IF;
    IF p_action='record' AND NOT public.study_valid_answers(study,p_wave,p_answers) THEN RETURN '{"outcome":"invalid"}'; END IF;
    SELECT participant_key INTO alias FROM public.research_study_participants WHERE study_id=p_study AND code_digest=scoped_digest;
    previously_enrolled := FOUND;
    IF NOT previously_enrolled THEN
        INSERT INTO public.research_study_participants(study_id,code_digest) VALUES(p_study,scoped_digest) RETURNING participant_key INTO alias;
    END IF;
    IF p_action='enroll' THEN
        RETURN jsonb_build_object('outcome',CASE WHEN previously_enrolled THEN 'retry' ELSE 'accepted' END,'data',jsonb_build_object('participantKey',alias));
    END IF;
    RETURN public.study_store_answers(p_study,alias,p_wave,p_answers);
END
$$;

CREATE FUNCTION public.study_enroll(bytea,uuid,uuid,text) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public AS $$ SELECT public.study_participant_change($1,$2,$3,'enroll',$4,NULL,NULL) $$;
CREATE FUNCTION public.study_record(bytea,uuid,uuid,integer,text,jsonb) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public AS $$ SELECT public.study_participant_change($1,$2,$3,'record',$5,$4,$6) $$;
CREATE FUNCTION public.study_withdraw(bytea,uuid,uuid,text) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public AS $$ SELECT public.study_participant_change($1,$2,$3,'withdraw',$4,NULL,NULL) $$;

CREATE VIEW public.research_study_exportable_records AS
    SELECT r.study_id,r.participant_key,r.wave,r.answers FROM public.research_study_records r
    JOIN public.research_study_participants p ON p.study_id=r.study_id AND p.participant_key=r.participant_key
    JOIN public.research_studies s ON s.id=r.study_id
    WHERE NOT EXISTS(SELECT FROM public.research_study_withdrawals w
        WHERE w.workspace_id=s.workspace_id AND w.study_id=r.study_id AND w.code_digest=p.code_digest);
REVOKE ALL ON public.research_study_exportable_records FROM PUBLIC, helpinsights_app;

CREATE TABLE public.research_study_export_audit (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    study_id uuid NOT NULL REFERENCES public.research_studies(id) ON DELETE CASCADE,
    requested_by uuid NOT NULL REFERENCES public.users(id),
    requested_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
ALTER TABLE public.research_study_export_audit ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.study_export(p_proof bytea, p_workspace uuid, p_study uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE study public.research_studies; row_limit integer; row_count integer; records jsonb;
BEGIN
    IF NOT public.study_access(p_proof,p_workspace) THEN RETURN '{"outcome":"forbidden"}'; END IF;
    -- Record changes and withdrawal take the same study row FOR UPDATE.
    SELECT * INTO study FROM public.research_studies WHERE id=p_study AND workspace_id=p_workspace FOR SHARE;
    IF NOT FOUND THEN RETURN '{"outcome":"missing"}'; END IF;
    IF study.expires_at<=clock_timestamp() THEN RETURN '{"outcome":"expired"}'; END IF;
    row_limit := least(10000,250000/(4+jsonb_array_length(study.config->'items')+jsonb_array_length(study.config->'scales')));
    SELECT count(*) INTO row_count FROM (SELECT 1 FROM public.research_study_exportable_records WHERE study_id=p_study LIMIT row_limit+1) bounded;
    IF row_count>row_limit THEN RETURN '{"outcome":"too_large"}'; END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('participantKey',r.participant_key,'wave',r.wave,'answers',r.answers)
        ORDER BY r.participant_key,r.wave),'[]'::jsonb) INTO records FROM public.research_study_exportable_records r WHERE r.study_id=p_study;
    INSERT INTO public.research_study_export_audit(study_id,requested_by) SELECT p_study,id FROM public.resolve_session(p_proof);
    RETURN jsonb_build_object('outcome','ok','data',jsonb_build_object('study',public.study_metadata(study),'records',records));
END
$$;

CREATE FUNCTION public.study_dispose(p_proof bytea,p_workspace uuid,p_study uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE deadline timestamptz;
BEGIN
    IF NOT public.study_access(p_proof,p_workspace) THEN RETURN '{"outcome":"forbidden"}'; END IF;
    SELECT expires_at INTO deadline FROM public.research_studies WHERE id=p_study AND workspace_id=p_workspace FOR UPDATE;
    IF NOT FOUND THEN
        IF EXISTS(SELECT FROM public.research_study_disposals WHERE workspace_id=p_workspace AND study_id=p_study)
            THEN RETURN '{"outcome":"ok","data":{"disposed":true}}'; END IF;
        RETURN '{"outcome":"missing"}';
    END IF;
    IF deadline > clock_timestamp() THEN RETURN '{"outcome":"not_due"}'; END IF;
    IF public.study_hold_active(p_study) THEN RETURN '{"outcome":"held"}'; END IF;
    INSERT INTO public.research_study_disposals VALUES (p_workspace,p_study);
    DELETE FROM public.research_studies WHERE id=p_study;
    DELETE FROM public.research_study_withdrawals WHERE workspace_id=p_workspace AND study_id=p_study;
    RETURN '{"outcome":"ok","data":{"disposed":true}}';
END
$$;

-- Recovery operators archive the restricted tombstone tables independently of older backups.
-- Each batch is a transaction and may be retried, including when a post-backup study is absent.
CREATE FUNCTION public.study_reconcile_tombstones(p_workspace uuid,p_batch jsonb) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE entry jsonb; sid uuid; digest_value bytea; affected integer := 0;
BEGIN
    IF p_workspace IS NULL OR jsonb_typeof(p_batch) IS DISTINCT FROM 'array' OR jsonb_array_length(p_batch)>1000
        THEN RAISE EXCEPTION 'Expected up to 1000 scoped recovery entries' USING ERRCODE='22023'; END IF;
    -- Restoring an older backup may bring back a rotated capability. Reissue links after recovery.
    DELETE FROM public.research_study_links l USING public.research_studies s WHERE s.id=l.study_id AND s.workspace_id=p_workspace;
    FOR entry IN SELECT value FROM jsonb_array_elements(p_batch) LOOP
        sid := (entry->>'studyId')::uuid;
        IF sid IS NULL OR (entry->>'workspaceId')::uuid IS DISTINCT FROM p_workspace
           OR EXISTS(SELECT FROM public.research_studies WHERE id=sid AND workspace_id<>p_workspace)
           THEN RAISE EXCEPTION 'Invalid study recovery scope' USING ERRCODE='22023'; END IF;
        PERFORM id FROM public.research_studies WHERE id=sid AND workspace_id=p_workspace FOR UPDATE;
        IF entry->>'kind'='dispose' AND entry-ARRAY['workspaceId','studyId','kind']='{}' THEN
            IF public.study_hold_active(sid) THEN RAISE EXCEPTION 'A current hold blocks replay of study disposal' USING ERRCODE='55000'; END IF;
            INSERT INTO public.research_study_disposals VALUES(p_workspace,sid) ON CONFLICT DO NOTHING;
            DELETE FROM public.research_studies WHERE id=sid AND workspace_id=p_workspace;
            DELETE FROM public.research_study_withdrawals WHERE workspace_id=p_workspace AND study_id=sid;
        ELSIF entry->>'kind'='withdraw' AND entry-ARRAY['workspaceId','studyId','kind','digest']='{}'
              AND entry->>'digest' ~ '^[0-9a-f]{64}$' THEN
            IF NOT EXISTS(SELECT FROM public.research_study_disposals WHERE workspace_id=p_workspace AND study_id=sid) THEN
                digest_value := decode(entry->>'digest','hex');
                INSERT INTO public.research_study_withdrawals VALUES(p_workspace,sid,digest_value) ON CONFLICT DO NOTHING;
                IF NOT public.study_hold_active(sid) THEN
                    DELETE FROM public.research_study_participants WHERE study_id=sid AND code_digest=digest_value;
                END IF;
            END IF;
        ELSE RAISE EXCEPTION 'Invalid study recovery entry' USING ERRCODE='22023';
        END IF;
        affected := affected+1;
    END LOOP;
    RETURN affected;
END
$$;

REVOKE ALL ON FUNCTION public.study_participant_change(bytea,uuid,uuid,text,text,integer,jsonb),
 public.study_metadata(public.research_studies), public.study_reconcile_tombstones(uuid,jsonb) FROM PUBLIC, helpinsights_app;
REVOKE ALL ON FUNCTION public.study_access(bytea,uuid), public.study_list(bytea,uuid), public.study_read(bytea,uuid,uuid),
 public.study_create(bytea,uuid,jsonb), public.study_enroll(bytea,uuid,uuid,text), public.study_record(bytea,uuid,uuid,integer,text,jsonb),
 public.study_withdraw(bytea,uuid,uuid,text), public.study_export(bytea,uuid,uuid), public.study_dispose(bytea,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.study_access(bytea,uuid), public.study_list(bytea,uuid), public.study_read(bytea,uuid,uuid),
 public.study_create(bytea,uuid,jsonb), public.study_enroll(bytea,uuid,uuid,text), public.study_record(bytea,uuid,uuid,integer,text,jsonb),
 public.study_withdraw(bytea,uuid,uuid,text), public.study_export(bytea,uuid,uuid), public.study_dispose(bytea,uuid,uuid) TO helpinsights_app;

CREATE TABLE public.research_study_links (
    token_digest bytea PRIMARY KEY CHECK (octet_length(token_digest)=32),
    study_id uuid NOT NULL,
    participant_key uuid NOT NULL,
    issued_by uuid NOT NULL REFERENCES public.users(id),
    UNIQUE(study_id,participant_key),
    FOREIGN KEY(study_id,participant_key) REFERENCES public.research_study_participants(study_id,participant_key) ON DELETE CASCADE
);
ALTER TABLE public.research_study_links ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.study_issue_link(p_proof bytea,p_workspace uuid,p_study uuid,p_code text,p_digest bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE enrollment jsonb; issuing_user uuid;
BEGIN
    IF NOT public.study_access(p_proof,p_workspace) THEN RETURN '{"outcome":"forbidden"}'; END IF;
    IF octet_length(p_digest) IS DISTINCT FROM 32 THEN RETURN '{"outcome":"invalid"}'; END IF;
    enrollment := public.study_enroll(p_proof,p_workspace,p_study,p_code);
    IF enrollment->>'outcome' NOT IN ('retry','accepted') THEN RETURN enrollment; END IF;
    SELECT id INTO STRICT issuing_user FROM public.resolve_session(p_proof);
    INSERT INTO public.research_study_links(token_digest,study_id,participant_key,issued_by)
        VALUES(p_digest,p_study,(enrollment->'data'->>'participantKey')::uuid,issuing_user)
        ON CONFLICT (study_id,participant_key) DO UPDATE SET token_digest=EXCLUDED.token_digest,issued_by=EXCLUDED.issued_by;
    RETURN '{"outcome":"ok","data":{}}';
EXCEPTION WHEN unique_violation THEN RETURN '{"outcome":"conflict"}';
END
$$;

-- Study links live across the issuing researcher's browser sessions. Local membership and
-- grants are checked on each use, and an Entra-backed group still requires current verified evidence.
CREATE FUNCTION public.study_link_allowed(p_researcher uuid,p_workspace uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT EXISTS (SELECT FROM public.workspace_memberships m,public.creator_tool_settings policy
        WHERE m.workspace_id=p_workspace AND m.user_id=p_researcher AND m.role IN ('owner','editor')
        AND EXISTS (SELECT FROM public.institutional_principal_bindings b WHERE b.user_id=m.user_id)
        AND policy.tool='research-studies' AND (policy.mode='university' OR (policy.mode='approved' AND EXISTS(
            SELECT FROM public.creator_tool_grants g WHERE g.tool=policy.tool AND g.workspace_id=p_workspace AND (
                (g.subject_type='user' AND g.subject_id=p_researcher) OR (g.subject_type='group' AND EXISTS (
                    SELECT FROM public.approved_identity_groups ag WHERE ag.id=g.subject_id AND (
                        (ag.entra_issuer IS NULL AND EXISTS (SELECT FROM public.approved_identity_group_members gm
                            WHERE gm.group_id=ag.id AND gm.user_id=p_researcher))
                        OR (ag.entra_issuer IS NOT NULL AND EXISTS (SELECT FROM public.sessions sess
                            JOIN public.university_session_group_memberships gm ON gm.token_hash=sess.token_hash
                            WHERE sess.user_id=p_researcher AND gm.group_id=ag.id AND gm.expires_at>statement_timestamp()
                              AND EXISTS(SELECT FROM public.resolve_session(sess.token_hash) active WHERE active.id=p_researcher)))
                    )
                ))
            )
        ))))
$$;

CREATE FUNCTION public.study_participant_read(p_digest bytea) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT COALESCE((SELECT jsonb_build_object('outcome','ok','data',jsonb_build_object(
        'title',s.config->'title','expiresAt',s.expires_at,'items',s.config->'items','waves',(
            SELECT jsonb_agg(jsonb_build_object('wave',w.wave,'label',wave_entry->'label','completed',r.wave IS NOT NULL) ORDER BY w.wave)
              FROM jsonb_array_elements(s.config->'waves') wave_entry JOIN public.research_study_waves w
              ON w.study_id=s.id AND w.wave=(wave_entry->>'wave')::integer LEFT JOIN public.research_study_records r
              ON r.study_id=s.id AND r.participant_key=l.participant_key AND r.wave=w.wave
        ))) FROM public.research_study_links l JOIN public.research_studies s ON s.id=l.study_id
        WHERE l.token_digest=p_digest AND s.expires_at>statement_timestamp() AND public.study_link_allowed(l.issued_by,s.workspace_id)),
        '{"outcome":"missing"}'::jsonb)
$$;

CREATE FUNCTION public.study_participant_record(p_digest bytea,p_wave integer,p_answers jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE study public.research_studies; link public.research_study_links; result jsonb;
BEGIN
    -- Re-read the capability after acquiring the study lock or a concurrent rotation could otherwise survive.
    SELECT s.* INTO study FROM public.research_studies s JOIN public.research_study_links l ON l.study_id=s.id
        WHERE l.token_digest=p_digest FOR UPDATE OF s;
    IF NOT FOUND OR study.expires_at<=clock_timestamp() THEN RETURN '{"outcome":"missing"}'; END IF;
    SELECT * INTO link FROM public.research_study_links WHERE token_digest=p_digest AND study_id=study.id;
    IF NOT FOUND OR NOT public.study_link_allowed(link.issued_by,study.workspace_id) THEN RETURN '{"outcome":"missing"}'; END IF;
    IF NOT public.study_valid_answers(study,p_wave,p_answers) THEN RETURN '{"outcome":"invalid"}'; END IF;
    result := public.study_store_answers(study.id,link.participant_key,p_wave,p_answers);
    IF result->>'outcome'='conflict' THEN RETURN result; END IF;
    RETURN jsonb_build_object('outcome',result->'outcome','data',jsonb_build_object('wave',p_wave));
END
$$;

REVOKE ALL ON FUNCTION public.study_store_answers(uuid,uuid,integer,jsonb),
 public.study_valid_answers(public.research_studies,integer,jsonb), public.study_link_allowed(uuid,uuid) FROM PUBLIC, helpinsights_app;
REVOKE ALL ON FUNCTION public.study_issue_link(bytea,uuid,uuid,text,bytea),public.study_participant_read(bytea),
 public.study_participant_record(bytea,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.study_issue_link(bytea,uuid,uuid,text,bytea),public.study_participant_read(bytea),
 public.study_participant_record(bytea,integer,jsonb) TO helpinsights_app;

REVOKE ALL ON FUNCTION public.study_version_pin(uuid,uuid),public.study_instrument_questions(jsonb) FROM PUBLIC, helpinsights_app;
REVOKE ALL ON FUNCTION public.study_instrument(bytea,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.study_instrument(bytea,uuid,uuid) TO helpinsights_app;

REVOKE ALL ON FUNCTION public.study_hold_active(uuid), public.study_purge_withdrawn(uuid,uuid,integer) FROM PUBLIC, helpinsights_app;
