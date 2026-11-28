ALTER TABLE public.live_sessions
    DROP CONSTRAINT live_sessions_mode_check,
    ADD CONSTRAINT live_sessions_mode_check
        CHECK (mode IN ('live_poll', 'game_show', 'classroom_learning'));

CREATE TABLE public.live_classroom_rules (
    session_id uuid PRIMARY KEY REFERENCES public.live_sessions (id) ON DELETE CASCADE,
    private_scoring boolean NOT NULL,
    questions jsonb NOT NULL CHECK (jsonb_typeof(questions) = 'object'),
    hint_position integer NOT NULL DEFAULT 0 CHECK (hint_position >= 0),
    explanation_position integer NOT NULL DEFAULT 0 CHECK (explanation_position >= 0)
);

ALTER TABLE public.live_classroom_rules ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.is_live_classroom_host_session(p_proof bytea)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.sessions s
        JOIN public.resolve_session(p_proof) actor ON actor.id = s.user_id
        WHERE s.token_hash = p_proof AND s.institutional_issuer IS NOT NULL
    )
$$;

CREATE FUNCTION public.configure_live_classroom(
    p_session uuid, p_proof bytea, p_private_scoring boolean, p_questions jsonb
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_version uuid;
BEGIN
    IF p_private_scoring IS NULL OR jsonb_typeof(p_questions) IS DISTINCT FROM 'object'
        OR NOT public.is_live_classroom_host_session(p_proof) THEN
        RETURN false;
    END IF;

    SELECT s.quiz_version_id INTO v_version
    FROM public.live_sessions s
    JOIN public.resolve_session(p_proof) actor ON actor.id = s.host_id
    JOIN public.survey_versions v ON v.id = s.quiz_version_id
    JOIN public.surveys survey ON survey.id = v.survey_id
    JOIN public.workspace_memberships m ON m.workspace_id = survey.workspace_id AND m.user_id = actor.id
    WHERE s.id = p_session AND s.mode = 'classroom_learning' AND s.state = 'lobby'
        AND m.role IN ('owner', 'editor') AND survey.status = 'published'
        AND public.live_version_is_open(s.quiz_version_id)
    FOR UPDATE OF s FOR SHARE OF m;
    IF NOT FOUND THEN RETURN false; END IF;
    IF (SELECT count(*) FROM public.live_poll_questions(v_version)) < 2 THEN RETURN false; END IF;

    IF EXISTS (
        SELECT 1 FROM jsonb_each(p_questions) rule
        LEFT JOIN public.live_poll_questions(v_version) q ON q.question->>'id' = rule.key
        WHERE q.question IS NULL OR jsonb_typeof(rule.value) <> 'object'
            OR EXISTS (
                SELECT 1 FROM jsonb_each(
                    CASE WHEN jsonb_typeof(rule.value) = 'object' THEN rule.value ELSE '{}'::jsonb END
                ) field
                WHERE field.key NOT IN ('hint', 'explanation', 'correctOptionCode')
                    OR jsonb_typeof(field.value) <> 'string'
                    OR (field.key IN ('hint', 'explanation') AND length(btrim(field.value #>> '{}')) NOT BETWEEN 1 AND 500)
            )
            OR (
                rule.value ? 'correctOptionCode' AND NOT EXISTS (
                    SELECT 1 FROM jsonb_array_elements(q.question->'options') option
                    WHERE option->>'code' = rule.value->>'correctOptionCode'
                )
            )
    ) OR (p_private_scoring AND EXISTS (
        SELECT 1 FROM public.live_poll_questions(v_version) q
        WHERE p_questions->(q.question->>'id')->>'correctOptionCode' IS NULL
    )) THEN RETURN false; END IF;

    INSERT INTO public.live_classroom_rules (session_id, private_scoring, questions)
    VALUES (p_session, p_private_scoring, p_questions)
    ON CONFLICT DO NOTHING;
    RETURN FOUND;
END
$$;

CREATE FUNCTION public.live_room_mode_available(
    p_room uuid, p_mode text, p_game_enabled boolean, p_classroom_enabled boolean
)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT CASE p_mode
        WHEN 'live_poll' THEN true
        WHEN 'game_show' THEN p_game_enabled IS TRUE AND EXISTS (
            SELECT 1 FROM public.live_game_rules WHERE session_id = p_room
        )
        WHEN 'classroom_learning' THEN p_classroom_enabled IS TRUE AND EXISTS (
            SELECT 1 FROM public.live_classroom_rules WHERE session_id = p_room
        )
        ELSE false
    END
$$;

ALTER FUNCTION public.command_live_room(bytea, uuid, integer, text, boolean)
    RENAME TO command_existing_live_room;
ALTER FUNCTION public.read_live_room_snapshot(uuid, bytea, boolean, boolean)
    RENAME TO read_existing_live_room_snapshot;
REVOKE EXECUTE ON FUNCTION public.command_existing_live_room(bytea, uuid, integer, text, boolean) FROM helpinsights_app;
REVOKE EXECUTE ON FUNCTION public.read_existing_live_room_snapshot(uuid, bytea, boolean, boolean) FROM helpinsights_app;
DROP FUNCTION public.join_live_room(bytea, bytea, boolean);
DROP FUNCTION public.submit_live_room_answer(uuid, bytea, text, integer, text, uuid, boolean);

CREATE FUNCTION public.join_live_room(
    p_pin_hash bytea, p_token_hash bytea, p_game_enabled boolean, p_classroom_enabled boolean DEFAULT false
)
RETURNS TABLE (id uuid, mode text, state text, revision integer)
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    WITH eligible_room AS MATERIALIZED (
        SELECT s.id FROM public.live_sessions s
        WHERE s.pin_hash = p_pin_hash AND s.pin_expires_at > now() AND s.state = 'lobby'
            AND public.live_version_is_open(s.quiz_version_id)
            AND public.live_room_mode_available(s.id, s.mode, p_game_enabled, p_classroom_enabled)
        FOR SHARE OF s
    ), admitted AS (
        INSERT INTO public.live_participants (session_id, token_hash)
        SELECT eligible_room.id, p_token_hash FROM eligible_room RETURNING session_id
    )
    SELECT s.id, s.mode, s.state, s.revision FROM public.live_sessions s
    JOIN admitted a ON a.session_id = s.id
$$;

CREATE FUNCTION public.command_live_room(
    p_proof bytea, p_session uuid, p_revision integer, p_command text,
    p_game_enabled boolean, p_classroom_enabled boolean DEFAULT false
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_mode text;
    v_room public.live_sessions%ROWTYPE;
    v_rules public.live_classroom_rules%ROWTYPE;
    v_rule jsonb;
BEGIN
    SELECT s.mode INTO v_mode FROM public.live_sessions s
    WHERE s.id = p_session AND public.live_version_is_open(s.quiz_version_id)
        AND public.live_room_mode_available(s.id, s.mode, p_game_enabled, p_classroom_enabled);
    IF NOT FOUND THEN RETURN 'forbidden'; END IF;
    IF v_mode = 'classroom_learning' AND NOT public.is_live_classroom_host_session(p_proof) THEN
        IF NOT EXISTS (SELECT 1 FROM public.resolve_session(p_proof)) THEN RETURN 'unauthorised'; END IF;
        RETURN 'forbidden';
    END IF;

    IF p_command IS NULL THEN RETURN 'conflict'; END IF;
    IF p_command NOT IN ('show_hint', 'reveal_explanation') THEN
        RETURN public.command_existing_live_room(p_proof, p_session, p_revision, p_command, p_game_enabled);
    END IF;
    IF v_mode <> 'classroom_learning' THEN RETURN 'conflict'; END IF;

    SELECT s.* INTO v_room FROM public.live_sessions s
    JOIN public.resolve_session(p_proof) actor ON actor.id = s.host_id
    JOIN public.survey_versions v ON v.id = s.quiz_version_id
    JOIN public.surveys survey ON survey.id = v.survey_id
    JOIN public.workspace_memberships m ON m.workspace_id = survey.workspace_id AND m.user_id = actor.id
    WHERE s.id = p_session AND m.role IN ('owner', 'editor')
    FOR UPDATE OF s FOR SHARE OF m;
    IF NOT FOUND THEN RETURN 'forbidden'; END IF;
    IF v_room.revision IS DISTINCT FROM p_revision OR v_room.state <> 'running'
        OR v_room.question_position = 0 THEN
        RETURN 'conflict';
    END IF;

    SELECT c.* INTO v_rules FROM public.live_classroom_rules c WHERE c.session_id = p_session;
    SELECT v_rules.questions->(q.question->>'id') INTO v_rule
    FROM public.live_poll_questions(v_room.quiz_version_id) q WHERE q.question_index = v_room.question_position;

    IF p_command = 'show_hint' THEN
        IF v_room.question_closed OR v_rule->>'hint' IS NULL
            OR v_rules.hint_position = v_room.question_position THEN RETURN 'conflict'; END IF;
        UPDATE public.live_classroom_rules SET hint_position = v_room.question_position WHERE session_id = p_session;
    ELSE
        IF NOT v_room.question_closed OR (v_rule->>'explanation' IS NULL AND NOT v_rules.private_scoring)
            OR v_rules.explanation_position = v_room.question_position THEN RETURN 'conflict'; END IF;
        UPDATE public.live_classroom_rules SET explanation_position = v_room.question_position WHERE session_id = p_session;
    END IF;

    UPDATE public.live_sessions SET revision = revision + 1 WHERE id = p_session;
    RETURN 'accepted';
END
$$;

CREATE FUNCTION public.read_live_room_snapshot(
    p_session uuid, p_proof bytea, p_host boolean, p_game_enabled boolean, p_classroom_enabled boolean DEFAULT false
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER STRICT
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_room public.live_sessions%ROWTYPE;
    v_snapshot jsonb;
    v_question jsonb;
    v_rule jsonb;
    v_rules public.live_classroom_rules%ROWTYPE;
    v_score integer;
BEGIN
    SELECT s.* INTO v_room FROM public.live_sessions s
    WHERE s.id = p_session AND public.live_version_is_open(s.quiz_version_id)
        AND public.live_room_mode_available(s.id, s.mode, p_game_enabled, p_classroom_enabled);
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF v_room.mode <> 'classroom_learning' THEN
        RETURN public.read_existing_live_room_snapshot(p_session, p_proof, p_host, p_game_enabled);
    END IF;
    IF p_host AND NOT public.is_live_classroom_host_session(p_proof) THEN RETURN NULL; END IF;
    -- Reuse the poll's existing actor, capability and current-question projection.
    v_snapshot := public.read_live_poll_question(p_session, p_proof, p_host);
    IF v_snapshot IS NULL OR NOT v_snapshot ? 'question' THEN RETURN v_snapshot; END IF;
    v_snapshot := v_snapshot - ARRAY['results', 'turnout'];
    v_question := v_snapshot->'question';
    SELECT c.* INTO v_rules FROM public.live_classroom_rules c WHERE c.session_id = p_session;
    v_rule := v_rules.questions->(v_question->>'id');

    IF v_rules.hint_position = v_room.question_position THEN
        v_question := v_question || jsonb_build_object('hint', v_rule->>'hint');
    END IF;
    IF v_rules.explanation_position = v_room.question_position THEN
        IF v_rule->>'explanation' IS NOT NULL THEN
            v_question := v_question || jsonb_build_object('explanation', v_rule->>'explanation');
        END IF;
        IF NOT p_host AND v_rules.private_scoring THEN
            SELECT (v.option_code = v_rule->>'correctOptionCode')::integer INTO v_score
            FROM public.live_poll_votes v
            JOIN public.live_participants p ON p.session_id = v.session_id AND p.id = v.participant_id
            WHERE v.session_id = p_session AND v.question_id = v_question->>'id'
                AND p.token_hash = p_proof AND p.expires_at > statement_timestamp();
            IF FOUND THEN v_snapshot := v_snapshot || jsonb_build_object('yourScore', v_score); END IF;
        END IF;
    END IF;
    IF p_host THEN
        v_snapshot := v_snapshot || jsonb_build_object(
            'canShowHint', v_room.state = 'running' AND NOT v_room.question_closed
                AND v_rule->>'hint' IS NOT NULL AND v_rules.hint_position <> v_room.question_position,
            'canRevealExplanation', v_room.state = 'running' AND v_room.question_closed
                AND (v_rule->>'explanation' IS NOT NULL OR v_rules.private_scoring)
                AND v_rules.explanation_position <> v_room.question_position
        );
    END IF;
    RETURN v_snapshot || jsonb_build_object('question', v_question);
END
$$;

CREATE FUNCTION public.submit_live_room_answer(
    p_session uuid, p_proof bytea, p_question text, p_revision integer, p_option text, p_key uuid,
    p_game_enabled boolean, p_classroom_enabled boolean DEFAULT false
)
RETURNS TABLE (result text, "questionId" text, "acceptedAt" timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_mode text;
BEGIN
    SELECT s.mode INTO v_mode FROM public.live_sessions s
    WHERE s.id = p_session AND public.live_version_is_open(s.quiz_version_id)
        AND public.live_room_mode_available(s.id, s.mode, p_game_enabled, p_classroom_enabled);
    IF NOT FOUND THEN result := 'forbidden'; RETURN NEXT; RETURN; END IF;
    IF v_mode = 'game_show' THEN
        RETURN QUERY SELECT * FROM public.submit_live_game_answer(p_session, p_proof, p_question, p_revision, p_option, p_key);
    ELSE
        RETURN QUERY SELECT * FROM public.submit_live_poll_vote(p_session, p_proof, p_question, p_revision, p_option, p_key);
    END IF;
END
$$;

REVOKE ALL ON FUNCTION public.is_live_classroom_host_session(bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.configure_live_classroom(uuid, bytea, boolean, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.live_room_mode_available(uuid, text, boolean, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.join_live_room(bytea, bytea, boolean, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.command_live_room(bytea, uuid, integer, text, boolean, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.read_live_room_snapshot(uuid, bytea, boolean, boolean, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_live_room_answer(uuid, bytea, text, integer, text, uuid, boolean, boolean) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.configure_live_classroom(uuid, bytea, boolean, jsonb) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.join_live_room(bytea, bytea, boolean, boolean) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.command_live_room(bytea, uuid, integer, text, boolean, boolean) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.read_live_room_snapshot(uuid, bytea, boolean, boolean, boolean) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.submit_live_room_answer(uuid, bytea, text, integer, text, uuid, boolean, boolean) TO helpinsights_app;
