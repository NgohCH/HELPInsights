import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { liveQuizFixture, twoQuestionGame } from "../fixtures/live-quiz.ts";

const privateFields =
  /"(?:correctOptionCode|correct_option_code|scoring|points|score|yourScore|leaderboard|results|turnout|ruleVersion)":/;

test("only an ended Game Show presenter can release private totals from two durable questions", async () => {
  const { api, owner, outsider, quizVersionId, sql } = await liveQuizFixture(
    twoQuestionGame,
    { Connection: "close" },
  );
  async function create() {
    const response = await api(
      "/live-sessions",
      "POST",
      {
        quizVersionId,
        mode: "game_show",
        scoring: {
          questions: [
            {
              questionCode: "workshop_rating",
              correctOptionCode: "useful",
              durationSeconds: 90,
            },
            {
              questionCode: "workshop_venue",
              correctOptionCode: "not_useful",
              durationSeconds: 120,
            },
          ],
        },
      },
      owner,
    );
    assert.equal(response.status, 201);
    return (await response.json()) as { id: string; pin: string };
  }
  async function join(pin: string) {
    const response = await api("/live-sessions/join", "POST", { pin });
    assert.equal(response.status, 200);
    return "Participant " + (await response.json()).participantToken;
  }
  const room = await create();
  const sealed = await create();
  const correct = await join(room.pin);
  const mixed = await join(room.pin);
  const abstained = await join(room.pin);
  const foreign = await join(sealed.pin);
  const path = "/live-sessions/" + room.id;
  const command = (
    command: string,
    expectedRevision: number,
    authorization = owner,
    endpoint = path,
  ) =>
    api(
      endpoint + "/commands",
      "POST",
      { command, expectedRevision: String(expectedRevision) },
      authorization,
    );
  const result = (authorization?: string, endpoint = path) =>
    api(endpoint + "/results", "GET", undefined, authorization);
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
  async function snapshot(authorization: string) {
    const response = await api(path, "GET", undefined, authorization);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.doesNotMatch(JSON.stringify(body), privateFields);
    return body;
  }
  async function step(name: string, revision: number) {
    const response = await command(name, revision);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.revision, revision + 1);
    assert.doesNotMatch(JSON.stringify(body), privateFields);
    return body;
  }
  async function receipt(response: Response) {
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(Object.keys(body).sort(), ["acceptedAt", "questionId"]);
    return body;
  }
  async function withheld(authorization: string, endpoint = path) {
    const response = await result(authorization, endpoint);
    assert.equal(response.status, 409);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.code, "CONFLICT");
    assert.equal(body.message, "Scores have not been released");
    assert.doesNotMatch(JSON.stringify(body), privateFields);
  }

  assert.equal((await command("release_scores", 1)).status, 409);
  assert.equal((await result()).status, 401);
  assert.equal((await result(foreign)).status, 403);
  assert.equal((await result(owner)).status, 403);
  await withheld(correct);

  const started = await step("start", 1);
  const first = await step("next_question", started.revision);
  const firstDeadline = first.question.closesAt;
  const firstKey = randomUUID();
  const firstReceipt = await receipt(
    await answer(correct, "rating", first.revision, "useful", firstKey),
  );
  await receipt(await answer(mixed, "rating", first.revision, "not_useful"));
  assert.equal((await snapshot(correct)).question.closesAt, firstDeadline);
  assert.equal((await command("release_scores", first.revision)).status, 409);
  const closed = await step("close_question", first.revision);
  const second = await step("next_question", closed.revision);
  assert.notEqual(second.question.closesAt, firstDeadline);
  const secondKey = randomUUID();
  const secondReceipt = await receipt(
    await answer(correct, "venue", second.revision, "not_useful", secondKey),
  );
  await receipt(await answer(mixed, "venue", second.revision, "not_useful"));
  const closedSecond = await step("close_question", second.revision);
  const ended = await step("end", closedSecond.revision);
  assert.equal(ended.state, "ended");
  assert.equal(ended.scoresReleased, undefined);
  assert.equal(ended.question.closesAt, second.question.closesAt);
  await withheld(correct);

  const clockAndRules = () =>
    sql(`
    SELECT opened_at::text, deadline_at::text, question_rules FROM public.live_game_rules WHERE session_id = '${room.id}'
  `);
  const attempts = () =>
    sql(`
    SELECT question_id, participant_id, option_code, points, rule_version, accepted_at::text, idempotency_key
    FROM public.live_game_attempts WHERE session_id = '${room.id}' ORDER BY question_id, participant_id
  `);
  const marker = () =>
    sql(`
    SELECT scores_released_at::text FROM public.live_game_rules WHERE session_id = '${room.id}'
  `);
  const before = { attempts: attempts(), clock: clockAndRules() };
  assert.equal(before.attempts.split("\n").length, 4);
  assert.equal(marker(), "");
  assert.equal(
    (await command("release_scores", ended.revision, outsider)).status,
    403,
  );
  assert.equal(
    (await command("release_scores", ended.revision, correct)).status,
    403,
  );
  assert.equal(
    (await command("release_scores", ended.revision - 1)).status,
    409,
  );
  assert.equal((await snapshot(owner)).revision, ended.revision);
  assert.equal(marker(), "");
  const releases = await Promise.all([
    command("release_scores", ended.revision),
    command("release_scores", ended.revision),
  ]);
  assert.deepEqual(releases.map(({ status }) => status).sort(), [200, 409]);
  const presenter = await releases.find(({ status }) => status === 200)!.json();
  assert.equal(presenter.scoresReleased, true);
  assert.equal(presenter.revision, ended.revision + 1);
  assert.equal(presenter.question.closesAt, second.question.closesAt);
  assert.doesNotMatch(JSON.stringify(presenter), privateFields);
  const guest = await snapshot(correct);
  assert.equal(guest.scoresReleased, undefined);
  assert.equal(guest.question.closesAt, second.question.closesAt);
  const released = marker();
  assert.match(released, /^\d{4}-\d\d-\d\d /);
  assert.equal(
    (await command("release_scores", presenter.revision)).status,
    409,
  );
  assert.equal((await snapshot(owner)).revision, presenter.revision);
  assert.equal(marker(), released);

  for (const [authorization, points] of [
    [correct, 2000],
    [mixed, 1000],
  ] as const) {
    const response = await result(authorization);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { points });
  }
  const missing = await result(abstained);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).message, "No score was recorded");
  assert.equal((await result(foreign)).status, 403);
  assert.equal((await result(owner)).status, 403);
  assert.deepEqual(
    await receipt(
      await answer(correct, "rating", first.revision, "useful", firstKey),
    ),
    firstReceipt,
  );
  assert.deepEqual(
    await receipt(
      await answer(correct, "venue", second.revision, "not_useful", secondKey),
    ),
    secondReceipt,
  );

  sql(`INSERT INTO public.research_consent_versions(survey_version_id, study_key, revision, notice)
    VALUES ('${quizVersionId}', 'synthetic-game-score-policy', 1, 'Synthetic consent fixture')`);
  try {
    assert.equal((await result(correct)).status, 403);
    assert.equal(
      (await command("release_scores", presenter.revision)).status,
      403,
    );
  } finally {
    sql(
      `DELETE FROM public.research_consent_versions WHERE survey_version_id = '${quizVersionId}'`,
    );
  }

  await step("archive", presenter.revision);
  assert.deepEqual(await (await result(correct)).json(), { points: 2000 });
  const proof = createHash("sha256")
    .update(correct.slice("Participant ".length))
    .digest("hex");
  sql(`UPDATE public.live_participants SET expires_at = clock_timestamp()
    WHERE session_id = '${room.id}' AND token_hash = decode('${proof}', 'hex')`);
  assert.equal((await result(correct)).status, 403);
  assert.deepEqual(await (await result(mixed)).json(), { points: 1000 });
  assert.deepEqual({ attempts: attempts(), clock: clockAndRules() }, before);
  assert.equal(marker(), released);

  const sealedPath = "/live-sessions/" + sealed.id;
  assert.equal((await command("end", 1, owner, sealedPath)).status, 200);
  assert.equal((await command("archive", 2, owner, sealedPath)).status, 200);
  assert.equal(
    (await command("release_scores", 3, owner, sealedPath)).status,
    409,
  );
  await withheld(foreign, sealedPath);
});
