ALTER TABLE public.live_game_rules
    ADD COLUMN question_rules jsonb CHECK (question_rules IS NULL OR jsonb_typeof(question_rules) = 'object');

CREATE FUNCTION public.configure_live_game_questions(p_session uuid, p_proof bytea, p_questions jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_version uuid;
    v_definition jsonb;
    v_question_count integer;
    v_first_rule jsonb;
BEGIN
    IF jsonb_typeof(p_questions) IS DISTINCT FROM 'object' THEN RETURN false; END IF;

    SELECT s.quiz_version_id, v.definition INTO v_version, v_definition
    FROM public.live_sessions s
    JOIN public.resolve_session(p_proof) actor ON actor.id = s.host_id
    JOIN public.survey_versions v ON v.id = s.quiz_version_id
    JOIN public.surveys survey ON survey.id = v.survey_id
    JOIN public.workspace_memberships m ON m.workspace_id = survey.workspace_id AND m.user_id = actor.id
    WHERE s.id = p_session AND s.mode = 'game_show' AND s.state = 'lobby'
        AND m.role IN ('owner', 'editor') AND survey.status = 'published'
        AND public.live_version_is_open(s.quiz_version_id)
    FOR UPDATE OF s FOR SHARE OF m, survey;
    IF NOT FOUND THEN RETURN false; END IF;

    SELECT count(*) INTO v_question_count FROM public.live_poll_questions(v_version);
    IF v_question_count < 2 OR v_question_count <> (SELECT count(*) FROM jsonb_object_keys(p_questions))
        OR EXISTS (
            SELECT 1 FROM jsonb_path_query(v_definition, '$.pages[*].questions[*]') q(question)
            WHERE q.question->>'type' IS DISTINCT FROM 'single_choice' OR q.question ? 'visibleWhen'
        ) OR EXISTS (
            SELECT 1 FROM public.live_poll_questions(v_version) q
            LEFT JOIN jsonb_each(p_questions) rule ON rule.key = q.question->>'code'
            WHERE (CASE WHEN jsonb_typeof(rule.value) = 'object'
                THEN rule.value - 'correctOptionCode' - 'durationSeconds' <> '{}'::jsonb
                ELSE true END)
                OR jsonb_typeof(rule.value->'correctOptionCode') IS DISTINCT FROM 'string'
                OR jsonb_typeof(rule.value->'durationSeconds') IS DISTINCT FROM 'number'
                OR (CASE WHEN rule.value->>'durationSeconds' ~ '^[0-9]{1,3}$'
                    THEN (rule.value->>'durationSeconds')::integer BETWEEN 5 AND 120
                    ELSE false END) IS NOT TRUE
                OR NOT EXISTS (
                    SELECT 1 FROM jsonb_array_elements(q.question->'options') option
                    WHERE option->>'code' = rule.value->>'correctOptionCode'
                )
        ) THEN RETURN false; END IF;

    SELECT p_questions->(q.question->>'code') INTO STRICT v_first_rule
    FROM public.live_poll_questions(v_version) q WHERE q.question_index = 1;
    INSERT INTO public.live_game_rules (session_id, quiz_version_id, correct_option_code, duration_seconds, question_rules)
    VALUES (p_session, v_version, v_first_rule->>'correctOptionCode', (v_first_rule->>'durationSeconds')::integer, p_questions)
    ON CONFLICT DO NOTHING;
    RETURN FOUND;
END
$$;

REVOKE ALL ON FUNCTION public.configure_live_game_questions(uuid, bytea, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.configure_live_game_questions(uuid, bytea, jsonb) TO helpinsights_app;

CREATE OR REPLACE FUNCTION public.command_existing_live_room(
    p_proof bytea, p_session uuid, p_revision integer, p_command text, p_game_enabled boolean
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    outcome text;
    opening timestamptz;
    active_rule jsonb;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM public.live_sessions s
        WHERE s.id = p_session AND public.live_version_is_open(s.quiz_version_id)
          AND (s.mode <> 'game_show' OR (p_game_enabled IS TRUE AND EXISTS (SELECT 1 FROM public.live_game_rules g WHERE g.session_id = s.id)))
    ) THEN
        RETURN 'forbidden';
    END IF;
    SELECT step.result INTO outcome FROM public.command_live_session(p_proof, p_session, p_revision, p_command) step;
    IF outcome = 'accepted' AND p_command = 'next_question' THEN
        opening := clock_timestamp();
        -- command_live_session holds the room lock. Its current question and
        -- active clock change together before an answer can acquire that lock.
        SELECT g.question_rules->(q.question->>'code') INTO active_rule
        FROM public.live_game_rules g
        JOIN public.live_sessions s ON s.id = g.session_id
        CROSS JOIN LATERAL public.live_poll_questions(s.quiz_version_id) q
        WHERE g.session_id = p_session AND q.question_index = s.question_position;

        UPDATE public.live_game_rules g
        SET correct_option_code = CASE WHEN g.question_rules IS NULL THEN g.correct_option_code ELSE active_rule->>'correctOptionCode' END,
            duration_seconds = CASE WHEN g.question_rules IS NULL THEN g.duration_seconds ELSE (active_rule->>'durationSeconds')::integer END,
            opened_at = opening,
            deadline_at = opening + make_interval(secs => CASE WHEN g.question_rules IS NULL
                THEN g.duration_seconds ELSE (active_rule->>'durationSeconds')::integer END)
        WHERE session_id = p_session AND (opened_at IS NULL OR question_rules IS NOT NULL);
    END IF;
    RETURN outcome;
END
$$;

CREATE OR REPLACE FUNCTION public.read_existing_live_room_snapshot(p_session uuid, p_proof bytea, p_host boolean, p_game_enabled boolean)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER STRICT
SET search_path = pg_catalog, public
AS $$
DECLARE
    state_snapshot jsonb;
    active_question jsonb;
    deadline timestamptz;
    multiple_questions boolean;
    explicitly_closed boolean;
BEGIN
    state_snapshot := public.read_live_poll_question(p_session, p_proof, p_host);
    IF state_snapshot IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.live_sessions s WHERE s.id = p_session AND public.live_version_is_open(s.quiz_version_id)
    ) THEN
        RETURN NULL;
    END IF;
    IF state_snapshot->>'mode' <> 'game_show' THEN RETURN state_snapshot; END IF;
    IF p_game_enabled IS NOT TRUE THEN RETURN NULL; END IF;
    SELECT g.deadline_at, g.question_rules IS NOT NULL, s.question_closed
    INTO deadline, multiple_questions, explicitly_closed
    FROM public.live_game_rules g JOIN public.live_sessions s ON s.id = g.session_id
    WHERE g.session_id = p_session;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF NOT state_snapshot ? 'question' THEN RETURN state_snapshot; END IF;

    active_question := state_snapshot->'question' || jsonb_build_object(
        'closesAt', deadline, 'open', (state_snapshot->'question'->>'open')::boolean AND deadline > statement_timestamp()
    );
    state_snapshot := state_snapshot - ARRAY['results', 'turnout', 'hasVoted'] || jsonb_build_object('question', active_question);
    IF p_host THEN
        IF multiple_questions THEN
            state_snapshot := state_snapshot || jsonb_build_object(
                'hasNextQuestion', coalesce((state_snapshot->>'hasNextQuestion')::boolean, false) AND explicitly_closed,
                'canCloseQuestion', state_snapshot->>'state' = 'running' AND NOT explicitly_closed
            );
        END IF;
        RETURN state_snapshot;
    END IF;
    RETURN state_snapshot || jsonb_build_object('hasVoted', EXISTS (
        SELECT 1 FROM public.live_game_attempts a
        JOIN public.live_participants p ON p.session_id = a.session_id AND p.id = a.participant_id
        WHERE a.session_id = p_session AND p.token_hash = p_proof AND a.question_id = active_question->>'id'
    ));
END
$$;

CREATE OR REPLACE FUNCTION public.command_live_session(
    p_token_hash bytea,
    p_session uuid,
    p_expected_revision integer,
    p_command text
)
RETURNS TABLE (
    result text, id uuid, mode text, state text, revision integer, "quizVersionId" uuid
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    actor_id uuid;
    room public.live_sessions%ROWTYPE;
    next_state text;
    next_position integer;
BEGIN
    SELECT a.id INTO actor_id FROM public.resolve_session(p_token_hash) a;
    IF NOT FOUND THEN
        result := 'unauthorised';
        RETURN NEXT;
        RETURN;
    END IF;

    SELECT s.* INTO room
    FROM public.live_sessions s
    JOIN public.survey_versions v ON v.id = s.quiz_version_id
    JOIN public.surveys survey ON survey.id = v.survey_id
    JOIN public.workspace_memberships m ON m.workspace_id = survey.workspace_id AND m.user_id = actor_id
    WHERE s.id = p_session AND s.host_id = actor_id AND m.role IN ('owner', 'editor')
    FOR UPDATE OF s FOR SHARE OF m;

    IF NOT FOUND THEN
        result := 'forbidden';
        RETURN NEXT;
        RETURN;
    END IF;

    next_position := room.question_position;
    next_state := CASE
        WHEN p_command = 'start' AND room.state = 'lobby' THEN 'running'
        WHEN p_command = 'pause' AND room.state = 'running' THEN 'paused'
        WHEN p_command = 'resume' AND room.state = 'paused' THEN 'running'
        WHEN p_command = 'end' AND room.state IN ('lobby', 'running', 'paused') THEN 'ended'
        WHEN p_command = 'archive' AND room.state = 'ended' THEN 'archived'
        WHEN p_command = 'next_question' AND room.state = 'running'
            AND (room.mode <> 'game_show' OR room.question_position = 0 OR room.question_closed
                OR NOT EXISTS (SELECT 1 FROM public.live_game_rules g
                    WHERE g.session_id = room.id AND g.question_rules IS NOT NULL)) THEN 'running'
        WHEN p_command = 'close_question' AND room.state = 'running'
            AND room.question_position > 0 AND NOT room.question_closed THEN 'running'
    END;
    IF p_command = 'next_question' THEN
        SELECT q.question_index INTO next_position FROM public.live_poll_questions(room.quiz_version_id) q
        WHERE q.question_index = room.question_position + 1;
    END IF;

    IF room.revision IS DISTINCT FROM p_expected_revision OR next_state IS NULL OR next_position IS NULL THEN
        result := 'conflict';
        RETURN NEXT;
        RETURN;
    END IF;

    RETURN QUERY
    UPDATE public.live_sessions stored
    SET state = next_state, revision = stored.revision + 1, question_position = next_position,
        question_revision = CASE
            WHEN p_command = 'next_question' OR
                (p_command = 'resume' AND next_position > 0 AND NOT stored.question_closed) THEN stored.revision + 1
            ELSE stored.question_revision
        END,
        question_closed = CASE
            WHEN p_command = 'close_question' THEN true
            WHEN p_command = 'next_question' THEN false
            ELSE stored.question_closed
        END
    WHERE stored.id = room.id
    RETURNING 'accepted'::text, stored.id, stored.mode, stored.state, stored.revision, stored.quiz_version_id;
END
$$;
