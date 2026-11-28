import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { liveQuizFixture, twoQuestionGame } from "../fixtures/live-quiz.ts";

const privateFields =
  /"(?:correctOptionCode|correct_option_code|scoring|points|score|yourScore|leaderboard|results|turnout|ruleVersion)":/;

test("two Game Show questions freeze independent deadlines and keep both scores private", async () => {
  const { api, owner, quizVersionId, sql } = await liveQuizFixture(
    twoQuestionGame,
    { Connection: "close" },
  );
  const surveyId = sql(
    `SELECT survey_id FROM public.survey_versions WHERE id = '${quizVersionId}'`,
  );
  const questions = [
    {
      questionCode: "workshop_rating",
      correctOptionCode: "useful",
      durationSeconds: 60,
    },
    {
      questionCode: "workshop_venue",
      correctOptionCode: "not_useful",
      durationSeconds: 120,
    },
  ];
  const create = (scoring: object) =>
    api(
      "/live-sessions",
      "POST",
      { surveyId, quizVersionId, mode: "game_show", scoring },
      owner,
    );
  for (const invalid of [
    { questions: questions.slice(0, 1) },
    { questions: [questions[0], questions[0]] },
    { questions: [...questions, { ...questions[0], questionCode: "extra" }] },
    { questions: [questions[0], { ...questions[1], questionCode: "venue" }] },
    {
      questions: [
        questions[0],
        { ...questions[1], correctOptionCode: "elsewhere" },
      ],
    },
    { questions: [questions[0], { ...questions[1], durationSeconds: 120.5 }] },
    { questions, correctOptionCode: "useful", durationSeconds: 60 },
  ])
    assert.equal((await create(invalid)).status, 400);
  assert.equal(
    sql(
      `SELECT count(*) FROM public.live_sessions WHERE quiz_version_id = '${quizVersionId}'`,
    ),
    "0",
  );

  const created = await create({ questions: [...questions].reverse() });
  assert.equal(created.status, 201, await created.clone().text());
  const { id, pin, ...createdSnapshot } = await created.json();
  assert.equal(createdSnapshot.quizVersionId, quizVersionId);
  assert.doesNotMatch(JSON.stringify(createdSnapshot), privateFields);
  const path = "/live-sessions/" + id;
  async function join() {
    const result = await api("/live-sessions/join", "POST", { pin });
    assert.equal(result.status, 200);
    const { participantToken, snapshot } = await result.json();
    assert.doesNotMatch(JSON.stringify(snapshot), privateFields);
    return "Participant " + participantToken;
  }
  const firstGuest = await join();
  const secondGuest = await join();
  const lateGuest = await join();
  const command = (name: string, revision: number) =>
    api(
      path + "/commands",
      "POST",
      { command: name, expectedRevision: String(revision) },
      owner,
    );
  async function transition(name: string, revision: number) {
    const result = await command(name, revision);
    assert.equal(result.status, 200);
    const snapshot = await result.json();
    assert.equal(snapshot.revision, revision + 1);
    assert.doesNotMatch(JSON.stringify(snapshot), privateFields);
    return snapshot;
  }
  const serverTime = () =>
    Number(sql("SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)"));
  async function open(revision: number, questionId: string, seconds: number) {
    const before = serverTime();
    const snapshot = await transition("next_question", revision);
    const after = serverTime();
    assert.equal(snapshot.question.id, questionId);
    assert.equal(snapshot.question.openedRevision, snapshot.revision);
    assert.equal(snapshot.question.open, true);
    const deadline = Date.parse(snapshot.question.closesAt);
    assert.ok(
      deadline >= before + seconds * 1000 && deadline <= after + seconds * 1000,
    );
    return snapshot;
  }
  async function read(authorization: string) {
    const response = await api(path, "GET", undefined, authorization);
    assert.equal(response.status, 200);
    const snapshot = await response.json();
    assert.doesNotMatch(JSON.stringify(snapshot), privateFields);
    return snapshot;
  }
  const answer = (
    authorization: string,
    questionId: string,
    openedRevision: number,
    option: string,
    key = randomUUID(),
  ) =>
    api(
      path + "/answers",
      "POST",
      { questionId, openedRevision, answer: option },
      authorization,
      { "Idempotency-Key": key },
    );
  async function receipt(response: Response) {
    assert.equal(response.status, 200);
    const value = await response.json();
    assert.deepEqual(Object.keys(value).sort(), ["acceptedAt", "questionId"]);
    return value;
  }

  const started = await transition("start", 1);
  const first = await open(started.revision, "rating", 60);
  assert.equal((await command("next_question", first.revision)).status, 409);
  assert.equal(
    (await read(firstGuest)).question.closesAt,
    first.question.closesAt,
  );
  const firstKey = randomUUID();
  const original = await receipt(
    await answer(firstGuest, "rating", first.revision, "useful", firstKey),
  );
  assert.equal(original.questionId, "rating");
  await receipt(
    await answer(secondGuest, "rating", first.revision, "not_useful"),
  );
  assert.equal((await read(firstGuest)).hasVoted, true);

  // A passed deadline blocks new submissions but still allows the host to close.
  sql(`UPDATE public.live_game_rules SET opened_at = clock_timestamp() - interval '61 seconds',
    deadline_at = clock_timestamp() - interval '1 second' WHERE session_id = '${id}'`);
  const expired = await read(owner);
  assert.equal(expired.question.open, false);
  assert.equal(expired.canCloseQuestion, true);
  assert.equal(expired.hasNextQuestion, false);
  assert.equal((await command("next_question", first.revision)).status, 409);
  assert.equal((await read(lateGuest)).hasVoted, false);
  assert.equal(
    (await answer(lateGuest, "rating", first.revision, "useful")).status,
    409,
  );
  const lateProof = createHash("sha256")
    .update(lateGuest.slice("Participant ".length))
    .digest("hex");
  assert.equal(
    sql(`
    SELECT count(a.participant_id)
    FROM public.live_participants p
    LEFT JOIN public.live_game_attempts a ON a.session_id = p.session_id AND a.participant_id = p.id
    WHERE p.session_id = '${id}' AND p.token_hash = decode('${lateProof}', 'hex')
    GROUP BY p.id
  `),
    "0",
  );

  const closed = await transition("close_question", first.revision);
  assert.equal(closed.question.open, false);
  assert.equal((await command("next_question", first.revision)).status, 409);
  const second = await open(closed.revision, "venue", 120);
  const newQuestion = await read(firstGuest);
  assert.equal(newQuestion.question.closesAt, second.question.closesAt);
  assert.equal(newQuestion.hasVoted, false);
  assert.equal(
    (await answer(firstGuest, "rating", first.revision, "useful")).status,
    409,
  );
  assert.equal(
    (await answer(firstGuest, "venue", first.revision, "not_useful")).status,
    409,
  );
  assert.deepEqual(
    await receipt(
      await answer(firstGuest, "rating", first.revision, "useful", firstKey),
    ),
    original,
  );
  assert.equal(
    (await answer(firstGuest, "venue", second.revision, "not_useful", firstKey))
      .status,
    409,
  );
  await receipt(
    await answer(firstGuest, "venue", second.revision, "not_useful"),
  );
  await receipt(await answer(secondGuest, "venue", second.revision, "useful"));
  const closedLast = await transition("close_question", second.revision);
  const ended = await transition("end", closedLast.revision);
  assert.equal(ended.state, "ended");
  assert.equal((await read(firstGuest)).state, "ended");
  assert.deepEqual(
    await receipt(
      await answer(firstGuest, "rating", first.revision, "useful", firstKey),
    ),
    original,
  );

  assert.equal(
    sql(`
    SELECT question_id, option_code, points, rule_version, quiz_version_id
    FROM public.live_game_attempts WHERE session_id = '${id}' ORDER BY question_id, points DESC
  `),
    [
      `rating|useful|1000|accuracy_v1|${quizVersionId}`,
      `rating|not_useful|0|accuracy_v1|${quizVersionId}`,
      `venue|not_useful|1000|accuracy_v1|${quizVersionId}`,
      `venue|useful|0|accuracy_v1|${quizVersionId}`,
    ].join("\n"),
  );
  assert.equal(
    sql(
      `SELECT count(*) FROM public.live_poll_votes WHERE session_id = '${id}'`,
    ),
    "0",
  );
  assert.equal(
    sql(
      `SELECT count(*) FROM public.responses WHERE survey_version_id = '${quizVersionId}'`,
    ),
    "0",
  );
});
