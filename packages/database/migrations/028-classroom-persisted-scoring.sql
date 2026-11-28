ALTER TABLE public.live_poll_votes
    ADD COLUMN points integer,
    ADD COLUMN rule_version text,
    ADD CONSTRAINT live_poll_vote_scoring CHECK (
        (points IS NULL AND rule_version IS NULL)
        OR (points IS NOT NULL AND rule_version IS NOT NULL
            AND points IN (0, 1) AND rule_version = 'classroom_accuracy_v1')
    );

-- Assign the result the original frozen key would have returned after reveal.
UPDATE public.live_poll_votes AS vote
SET points = (vote.option_code = rules.questions->vote.question_id->>'correctOptionCode')::integer,
    rule_version = 'classroom_accuracy_v1'
FROM public.live_classroom_rules AS rules
JOIN public.live_sessions AS room ON room.id = rules.session_id
WHERE vote.session_id = rules.session_id AND room.mode = 'classroom_learning'
    AND rules.private_scoring;

CREATE FUNCTION public.score_classroom_vote()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    correct_option text;
BEGIN
    NEW.points := NULL;
    NEW.rule_version := NULL;

    SELECT rules.questions->NEW.question_id->>'correctOptionCode' INTO correct_option
    FROM public.live_classroom_rules AS rules
    JOIN public.live_sessions AS room ON room.id = rules.session_id
    WHERE rules.session_id = NEW.session_id AND room.mode = 'classroom_learning'
        AND rules.private_scoring;

    IF FOUND THEN
        NEW.points := (NEW.option_code = correct_option)::integer;
        NEW.rule_version := 'classroom_accuracy_v1';
    END IF;
    RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.score_classroom_vote() FROM PUBLIC;

-- The existing insert and unique constraints keep receipt and score atomic on retries.
CREATE TRIGGER score_classroom_vote
    BEFORE INSERT ON public.live_poll_votes
    FOR EACH ROW EXECUTE FUNCTION public.score_classroom_vote();

CREATE OR REPLACE FUNCTION public.read_live_room_snapshot(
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
            SELECT v.points INTO v_score
            FROM public.live_poll_votes v
            JOIN public.live_participants p ON p.session_id = v.session_id AND p.id = v.participant_id
            WHERE v.session_id = p_session AND v.question_id = v_question->>'id'
                AND p.token_hash = p_proof AND p.expires_at > statement_timestamp();
            IF v_score IS NOT NULL THEN
                v_snapshot := v_snapshot || jsonb_build_object('yourScore', v_score);
            END IF;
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
