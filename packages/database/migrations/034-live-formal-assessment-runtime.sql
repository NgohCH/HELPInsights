ALTER TABLE public.live_assessment_rooms
    ADD COLUMN answer_key jsonb CHECK (answer_key IS NULL OR jsonb_typeof(answer_key) = 'object'),
    ADD COLUMN results_released_at timestamptz,
    ADD CHECK (results_released_at IS NULL OR answer_key IS NOT NULL);

ALTER TABLE public.live_assessment_attempts ADD UNIQUE (session_id, id);

CREATE TABLE public.live_assessment_answers (
    receipt_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id uuid NOT NULL,
    attempt_id uuid NOT NULL,
    question_id text NOT NULL,
    option_code text NOT NULL,
    opened_revision integer NOT NULL CHECK (opened_revision > 0),
    idempotency_key uuid NOT NULL,
    accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    points integer NOT NULL CHECK (points IN (0, 1)),
    rule_version text NOT NULL DEFAULT 'formal_accuracy_v1' CHECK (rule_version = 'formal_accuracy_v1'),
    FOREIGN KEY (session_id, attempt_id) REFERENCES public.live_assessment_attempts (session_id, id) ON DELETE CASCADE,
    UNIQUE (attempt_id, question_id),
    UNIQUE (attempt_id, idempotency_key)
);

ALTER TABLE public.live_assessment_answers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.live_assessment_answers FROM PUBLIC, helpinsights_app;

CREATE FUNCTION public.formal_assessment_definition_ready(p_definition jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public
AS $$
    SELECT count(*) >= 2 AND coalesce(
        bool_and((q.question->>'type' = 'single_choice') IS TRUE AND NOT (q.question ? 'visibleWhen')),
        false
    )
    FROM jsonb_path_query(p_definition, '$.pages[*].questions[*]') q(question)
$$;

CREATE FUNCTION public.formal_assessment_answer_key(p_version uuid, p_choices jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT CASE WHEN count(*) = jsonb_array_length(p_choices)
        AND count(DISTINCT q.question->>'id') = jsonb_array_length(p_choices)
        AND count(*) = (SELECT count(*) FROM public.live_poll_questions(p_version))
        THEN jsonb_object_agg(q.question->>'id', choice.spec->>'correctOptionCode') END
    FROM public.live_poll_questions(p_version) q
    JOIN jsonb_array_elements(p_choices) choice(spec)
        ON choice.spec->>'questionCode' = q.question->>'code'
        AND jsonb_typeof(choice.spec->'questionCode') = 'string'
        AND jsonb_typeof(choice.spec->'correctOptionCode') = 'string'
    WHERE EXISTS (
        SELECT 1 FROM jsonb_array_elements(q.question->'options') offered(option)
        WHERE offered.option->>'code' = choice.spec->>'correctOptionCode'
    )
$$;

CREATE FUNCTION public.create_live_assessment(
    p_proof bytea, p_survey uuid, p_version uuid, p_pin_hash bytea, p_choices jsonb
)
RETURNS TABLE (outcome text, lobby jsonb)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_actor uuid := public.lock_live_assessment_actor(p_proof);
    v_workspace uuid;
    v_version uuid;
    v_definition jsonb;
    v_policy uuid;
    v_room public.live_sessions%ROWTYPE;
    v_key jsonb;
BEGIN
    IF v_actor IS NULL THEN RETURN QUERY SELECT 'unauthorised'::text, NULL::jsonb; RETURN; END IF;

    SELECT s.workspace_id INTO v_workspace
    FROM public.surveys s
    JOIN public.workspace_memberships m ON m.workspace_id = s.workspace_id AND m.user_id = v_actor
    WHERE s.id = p_survey AND s.status = 'published' AND m.role IN ('owner', 'editor')
    FOR SHARE OF s, m;
    IF NOT FOUND THEN RETURN QUERY SELECT 'forbidden'::text, NULL::jsonb; RETURN; END IF;

    SELECT v.id, v.definition INTO v_version, v_definition FROM public.survey_versions v
    WHERE v.survey_id = p_survey ORDER BY v.version DESC LIMIT 1;
    IF v_version IS DISTINCT FROM p_version THEN
        RETURN QUERY SELECT 'conflict'::text, NULL::jsonb; RETURN;
    END IF;

    SELECT p.id INTO v_policy FROM public.distributions d
    JOIN public.university_eligibility_policies p ON p.id = d.university_policy_id
    WHERE d.survey_version_id = v_version AND d.eligibility_mode = 'university'
        AND p.workspace_id = v_workspace AND p.approved_at <= clock_timestamp() AND p.withdrawn_at IS NULL
    FOR SHARE OF d, p;
    IF NOT FOUND OR EXISTS (
        SELECT 1 FROM public.research_consent_versions c WHERE c.survey_version_id = v_version
    ) THEN
        RETURN QUERY SELECT 'forbidden'::text, NULL::jsonb; RETURN;
    END IF;

    IF NOT public.formal_assessment_definition_ready(v_definition) THEN
        RETURN QUERY SELECT 'invalid'::text, NULL::jsonb; RETURN;
    END IF;
    IF p_choices IS NOT NULL THEN
        IF jsonb_typeof(p_choices) <> 'array' THEN
            RETURN QUERY SELECT 'invalid'::text, NULL::jsonb; RETURN;
        END IF;
        v_key := public.formal_assessment_answer_key(v_version, p_choices);
        IF v_key IS NULL THEN RETURN QUERY SELECT 'invalid'::text, NULL::jsonb; RETURN; END IF;
    END IF;

    IF public.lock_live_assessment_actor(p_proof) IS DISTINCT FROM v_actor THEN
        RETURN QUERY SELECT 'unauthorised'::text, NULL::jsonb; RETURN;
    END IF;
    BEGIN
        INSERT INTO public.live_sessions (quiz_version_id, host_id, mode, pin_hash)
        VALUES (v_version, v_actor, 'formal_assessment', p_pin_hash)
        ON CONFLICT (pin_hash) DO NOTHING RETURNING * INTO v_room;
        IF NOT FOUND THEN RETURN QUERY SELECT 'pin_conflict'::text, NULL::jsonb; RETURN; END IF;

        IF public.lock_live_assessment_actor(p_proof) IS DISTINCT FROM v_actor THEN
            RAISE SQLSTATE 'P0341' USING MESSAGE = 'Formal presenter session expired';
        END IF;
        INSERT INTO public.live_assessment_rooms (session_id, university_policy_id, answer_key)
        VALUES (v_room.id, v_policy, v_key);
    EXCEPTION WHEN SQLSTATE 'P0341' THEN
        RETURN QUERY SELECT 'unauthorised'::text, NULL::jsonb; RETURN;
    END;

    RETURN QUERY SELECT 'accepted'::text, jsonb_build_object(
        'id', v_room.id, 'mode', v_room.mode, 'state', v_room.state, 'revision', v_room.revision,
        'quizVersionId', v_room.quiz_version_id, 'pinExpiresAt', v_room.pin_expires_at
    );
END
$$;

CREATE OR REPLACE FUNCTION public.create_live_assessment(p_proof bytea, p_survey uuid, p_version uuid, p_pin_hash bytea)
RETURNS TABLE (outcome text, lobby jsonb)
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT * FROM public.create_live_assessment(p_proof, p_survey, p_version, p_pin_hash, NULL::jsonb)
$$;

CREATE FUNCTION public.read_formal_assessment_launch(p_proof bytea, p_survey uuid)
RETURNS TABLE (outcome text, publication jsonb)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_actor uuid := public.lock_live_assessment_actor(p_proof);
    v_workspace uuid;
    v_version uuid;
    v_definition jsonb;
BEGIN
    IF v_actor IS NULL THEN RETURN QUERY SELECT 'unauthorised'::text, NULL::jsonb; RETURN; END IF;
    SELECT s.workspace_id INTO v_workspace FROM public.surveys s
    JOIN public.workspace_memberships m ON m.workspace_id = s.workspace_id AND m.user_id = v_actor
    WHERE s.id = p_survey AND m.role IN ('owner', 'editor');
    IF NOT FOUND THEN RETURN QUERY SELECT 'forbidden'::text, NULL::jsonb; RETURN; END IF;

    SELECT v.id, v.definition INTO v_version, v_definition FROM public.survey_versions v
    JOIN public.surveys s ON s.id = v.survey_id
    WHERE v.survey_id = p_survey AND s.status = 'published'
    ORDER BY v.version DESC LIMIT 1;
    IF NOT public.formal_assessment_definition_ready(v_definition) OR NOT EXISTS (
        SELECT 1 FROM public.distributions d
        JOIN public.university_eligibility_policies p ON p.id = d.university_policy_id
        WHERE d.survey_version_id = v_version AND d.eligibility_mode = 'university'
            AND p.workspace_id = v_workspace AND p.approved_at <= clock_timestamp() AND p.withdrawn_at IS NULL
    ) OR EXISTS (
        SELECT 1 FROM public.research_consent_versions c WHERE c.survey_version_id = v_version
    ) THEN
        RETURN QUERY SELECT 'accepted'::text, NULL::jsonb; RETURN;
    END IF;
    RETURN QUERY
    SELECT 'accepted'::text, jsonb_build_object(
        'id', v_version, 'title', v_definition->>'title',
        'questions', jsonb_agg(jsonb_build_object(
            'code', q.question->>'code', 'title', q.question->>'title', 'options', q.question->'options'
        ) ORDER BY q.question_index)
    )
    FROM public.live_poll_questions(v_version) q;
END
$$;


CREATE FUNCTION public.lock_formal_assessment_runtime(
    p_proof bytea, p_session uuid, p_audience text, p_command boolean
)
RETURNS TABLE (
    outcome text, room public.live_sessions, attempt_id uuid, scoring_key jsonb, released boolean
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_actor uuid := public.lock_live_assessment_actor(p_proof);
    v_access record;
BEGIN
    IF v_actor IS NULL THEN outcome := 'unauthorised'; RETURN NEXT; RETURN; END IF;

    IF p_command THEN
        SELECT s.* INTO room FROM public.live_sessions s
        WHERE s.id = p_session AND s.mode = 'formal_assessment' FOR UPDATE;
    ELSE
        SELECT s.* INTO room FROM public.live_sessions s
        WHERE s.id = p_session AND s.mode = 'formal_assessment' FOR SHARE;
    END IF;
    IF NOT FOUND THEN outcome := 'forbidden'; RETURN NEXT; RETURN; END IF;

    SELECT r.answer_key, r.results_released_at IS NOT NULL INTO scoring_key, released
    FROM public.live_assessment_rooms r
    JOIN public.university_eligibility_policies p ON p.id = r.university_policy_id
    WHERE r.session_id = p_session AND p.approved_at <= clock_timestamp() AND p.withdrawn_at IS NULL
    FOR SHARE OF p;
    IF NOT FOUND THEN outcome := 'forbidden'; RETURN NEXT; RETURN; END IF;

    IF p_audience = 'host' OR (p_audience IS NULL AND room.host_id = v_actor) THEN
        PERFORM 1 FROM public.survey_versions v
        JOIN public.surveys s ON s.id = v.survey_id
        JOIN public.workspace_memberships m ON m.workspace_id = s.workspace_id AND m.user_id = v_actor
        WHERE v.id = room.quiz_version_id AND room.host_id = v_actor AND m.role IN ('owner', 'editor')
        FOR SHARE OF m;
        IF NOT FOUND THEN outcome := 'forbidden'; RETURN NEXT; RETURN; END IF;
    ELSIF p_audience IS NULL OR p_audience = 'learner' THEN
        SELECT a.* INTO v_access FROM public.access_live_assessment_attempt(p_proof, NULL, p_session) a;
        IF v_access.outcome <> 'accepted' THEN outcome := v_access.outcome; RETURN NEXT; RETURN; END IF;
        attempt_id := v_access.attempt_id;
    ELSE
        outcome := 'forbidden'; RETURN NEXT; RETURN;
    END IF;

    outcome := CASE WHEN public.lock_live_assessment_actor(p_proof) = v_actor
        THEN 'accepted' ELSE 'unauthorised' END;
    RETURN NEXT;
END
$$;

CREATE FUNCTION public.read_formal_assessment_snapshot(p_proof bytea, p_session uuid, p_audience text)
RETURNS TABLE (outcome text, snapshot jsonb)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_access record;
    v_room public.live_sessions%ROWTYPE;
    v_question jsonb;
    v_points integer;
    v_host boolean;
BEGIN
    SELECT a.* INTO v_access FROM public.lock_formal_assessment_runtime(p_proof, p_session, p_audience, false) a;
    IF v_access.outcome <> 'accepted' THEN RETURN QUERY SELECT v_access.outcome, NULL::jsonb; RETURN; END IF;
    v_room := v_access.room;
    v_host := v_access.attempt_id IS NULL;
    snapshot := jsonb_build_object(
        'id', v_room.id, 'mode', v_room.mode, 'state', v_room.state, 'revision', v_room.revision,
        'resultsReleased', v_access.released
    );

    IF v_host THEN
        snapshot := snapshot || jsonb_build_object(
            'quizVersionId', v_room.quiz_version_id,
            'hasNextQuestion', v_room.question_position < (
                SELECT count(*) FROM jsonb_object_keys(v_access.scoring_key)
            )
        );
    END IF;

    IF v_room.state = 'running' AND v_room.question_position > 0 THEN
        SELECT q.question INTO v_question FROM public.live_poll_questions(v_room.quiz_version_id) q
        WHERE q.question_index = v_room.question_position;
        snapshot := snapshot || jsonb_build_object('question', jsonb_build_object(
            'id', v_question->>'id', 'title', v_question->>'title', 'options', v_question->'options',
            'openedRevision', v_room.question_revision, 'open', NOT v_room.question_closed
        ));
        IF NOT v_host THEN
            snapshot := snapshot || jsonb_build_object('hasVoted', EXISTS (
                SELECT 1 FROM public.live_assessment_answers a
                WHERE a.attempt_id = v_access.attempt_id AND a.question_id = v_question->>'id'
            ));
        END IF;
    END IF;

    IF NOT v_host AND v_access.released THEN
        SELECT coalesce(sum(a.points), 0) INTO v_points FROM public.live_assessment_answers a
        WHERE a.attempt_id = v_access.attempt_id;
        snapshot := snapshot || jsonb_build_object('yourScore', jsonb_build_object(
            'points', v_points, 'maximum', (SELECT count(*) FROM jsonb_object_keys(v_access.scoring_key))
        ));
    END IF;
    outcome := 'accepted';
    RETURN NEXT;
END
$$;

CREATE FUNCTION public.command_formal_assessment(p_proof bytea, p_session uuid, p_revision integer, p_command text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_access record;
    v_room public.live_sessions%ROWTYPE;
    v_question_total integer;
BEGIN
    SELECT a.* INTO v_access FROM public.lock_formal_assessment_runtime(p_proof, p_session, 'host', true) a;
    IF v_access.outcome <> 'accepted' THEN RETURN v_access.outcome; END IF;
    v_room := v_access.room;
    IF v_access.scoring_key IS NULL OR v_room.revision IS DISTINCT FROM p_revision THEN RETURN 'conflict'; END IF;

    SELECT count(*) INTO v_question_total FROM jsonb_object_keys(v_access.scoring_key);
    IF NOT coalesce(CASE p_command
        WHEN 'start' THEN v_room.state = 'lobby'
        WHEN 'next_question' THEN v_room.state = 'running'
            AND (v_room.question_position = 0 OR v_room.question_closed)
            AND v_room.question_position < v_question_total
        WHEN 'close_question' THEN v_room.state = 'running' AND v_room.question_position > 0 AND NOT v_room.question_closed
        WHEN 'end' THEN v_room.state = 'running' AND (v_room.question_position = 0 OR v_room.question_closed)
        WHEN 'release_results' THEN v_room.state = 'ended' AND NOT v_access.released
    END, false) THEN RETURN 'conflict'; END IF;

    BEGIN
        UPDATE public.live_sessions SET
            revision = revision + 1,
            state = CASE p_command WHEN 'start' THEN 'running' WHEN 'end' THEN 'ended' ELSE state END,
            question_position = CASE WHEN p_command = 'next_question' THEN question_position + 1 ELSE question_position END,
            question_revision = CASE WHEN p_command = 'next_question' THEN revision + 1 ELSE question_revision END,
            question_closed = CASE p_command WHEN 'close_question' THEN true WHEN 'next_question' THEN false ELSE question_closed END
        WHERE id = p_session;

        IF p_command = 'release_results' THEN
            UPDATE public.live_assessment_rooms SET results_released_at = clock_timestamp()
            WHERE session_id = p_session;
        END IF;

        IF public.lock_live_assessment_actor(p_proof) IS DISTINCT FROM v_room.host_id THEN
            RAISE SQLSTATE 'P0342' USING MESSAGE = 'Formal presenter session expired';
        END IF;
    EXCEPTION WHEN SQLSTATE 'P0342' THEN
        RETURN 'unauthorised';
    END;

    RETURN 'accepted';
END
$$;

CREATE FUNCTION public.submit_formal_assessment_answer(
    p_proof bytea, p_session uuid, p_question text, p_revision integer, p_option text, p_key uuid
)
RETURNS TABLE (outcome text, receipt jsonb)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_access record;
    v_room public.live_sessions%ROWTYPE;
    v_answer public.live_assessment_answers%ROWTYPE;
    v_question jsonb;
    v_denial text;
BEGIN
    SELECT a.* INTO v_access FROM public.lock_formal_assessment_runtime(p_proof, p_session, 'learner', false) a;
    IF v_access.outcome <> 'accepted' THEN RETURN QUERY SELECT v_access.outcome, NULL::jsonb; RETURN; END IF;
    v_room := v_access.room;

    -- Serialize submissions in the same attempt before testing retry and uniqueness.
    PERFORM 1 FROM public.live_assessment_attempts t WHERE t.id = v_access.attempt_id FOR UPDATE;
    IF NOT FOUND THEN RETURN QUERY SELECT 'forbidden'::text, NULL::jsonb; RETURN; END IF;

    SELECT a.outcome INTO v_denial FROM public.access_live_assessment_attempt(p_proof, NULL, p_session) a;
    IF v_denial <> 'accepted' THEN RETURN QUERY SELECT v_denial, NULL::jsonb; RETURN; END IF;

    SELECT a.* INTO v_answer FROM public.live_assessment_answers a
    WHERE a.attempt_id = v_access.attempt_id AND a.idempotency_key = p_key;
    IF FOUND THEN
        IF ROW(v_answer.question_id, v_answer.opened_revision, v_answer.option_code)
            IS DISTINCT FROM ROW(p_question, p_revision, p_option) THEN
            RETURN QUERY SELECT 'conflict'::text, NULL::jsonb; RETURN;
        END IF;
    ELSE
        IF v_room.state <> 'running' OR v_room.question_closed OR v_room.question_revision IS DISTINCT FROM p_revision
            OR p_key IS NULL OR v_access.scoring_key IS NULL THEN
            RETURN QUERY SELECT 'conflict'::text, NULL::jsonb; RETURN;
        END IF;

        SELECT q.question INTO v_question FROM public.live_poll_questions(v_room.quiz_version_id) q
        WHERE q.question_index = v_room.question_position AND q.question->>'id' = p_question;
        IF NOT FOUND THEN RETURN QUERY SELECT 'conflict'::text, NULL::jsonb; RETURN; END IF;
        IF NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_question->'options') choice(option)
            WHERE choice.option->>'code' = p_option
        ) THEN
            RETURN QUERY SELECT 'invalid'::text, NULL::jsonb; RETURN;
        END IF;

        BEGIN
            INSERT INTO public.live_assessment_answers (
                session_id, attempt_id, question_id, option_code, opened_revision, idempotency_key, points
            )
            VALUES (
                p_session, v_access.attempt_id, p_question, p_option, p_revision, p_key,
                (p_option = v_access.scoring_key->>p_question)::integer
            )
            ON CONFLICT DO NOTHING RETURNING * INTO v_answer;
            IF NOT FOUND THEN RETURN QUERY SELECT 'conflict'::text, NULL::jsonb; RETURN; END IF;

            SELECT a.outcome INTO v_denial FROM public.access_live_assessment_attempt(p_proof, NULL, p_session) a;
            IF v_denial <> 'accepted' THEN
                RAISE SQLSTATE 'P0343' USING MESSAGE = 'Formal learner eligibility expired';
            END IF;
        EXCEPTION WHEN SQLSTATE 'P0343' THEN
            RETURN QUERY SELECT v_denial, NULL::jsonb; RETURN;
        END;
    END IF;

    RETURN QUERY SELECT 'accepted'::text, jsonb_build_object(
        'receiptId', v_answer.receipt_id, 'questionId', v_answer.question_id, 'acceptedAt', v_answer.accepted_at
    );
END
$$;

REVOKE ALL ON FUNCTION public.formal_assessment_definition_ready(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.formal_assessment_answer_key(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.lock_formal_assessment_runtime(bytea, uuid, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_live_assessment(bytea, uuid, uuid, bytea, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.read_formal_assessment_launch(bytea, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.read_formal_assessment_snapshot(bytea, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.command_formal_assessment(bytea, uuid, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_formal_assessment_answer(bytea, uuid, text, integer, text, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.create_live_assessment(bytea, uuid, uuid, bytea, jsonb) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.read_formal_assessment_launch(bytea, uuid) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.read_formal_assessment_snapshot(bytea, uuid, text) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.command_formal_assessment(bytea, uuid, integer, text) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.submit_formal_assessment_answer(bytea, uuid, text, integer, text, uuid) TO helpinsights_app;
