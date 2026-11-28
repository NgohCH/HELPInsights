import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import WebSocket from "ws";
import { formalFixture } from "../fixtures/live-formal-assessment.ts";

const assessment = {
  questions: [
    { questionCode: "workshop_rating", correctOptionCode: "useful" },
    { questionCode: "workshop_venue", correctOptionCode: "not_useful" },
  ],
};

function assertPrivate(projection: unknown) {
  assert.doesNotMatch(
    JSON.stringify(projection),
    /"(?:correctOptionCode|leaderboard|participants|peerScores|participantToken|answerKey|points|ruleVersion|yourScore)":/,
  );
}

test("a signed Formal room freezes keys, records private scores and releases only the current learner's total", async () => {
  const fixture = await formalFixture();
  const {
    api,
    host,
    learnerFirst,
    learnerSecond,
    secondLearner,
    learnerWithNewerGrant,
    publicCreator,
    surveyId,
    version,
    sql,
  } = fixture;

  const create = (rules: typeof assessment, identity = host) =>
    api(
      "/live-sessions",
      "POST",
      {
        mode: "formal_assessment",
        surveyId,
        quizVersionId: version.id,
        assessment: rules,
      },
      identity,
    );
  const started = await create(assessment);
  assert.equal(
    started.status,
    201,
    "saved Formal setup accepts a complete immutable answer key",
  );
  const lobby = await started.json();
  assertPrivate(lobby);
  const { id, pin } = lobby;
  assert.match(id, /^[a-f0-9-]{36}$/);
  assert.equal(lobby.revision, 1);
  assert.equal(
    (await create({ questions: assessment.questions.slice(0, 1) })).status,
    400,
  );
  assert.equal(
    (
      await create({
        questions: [
          assessment.questions[0],
          { ...assessment.questions[1], correctOptionCode: "unknown_option" },
        ],
      })
    ).status,
    400,
  );
  assert.equal((await create(assessment, learnerFirst)).status, 403);
  assert.equal((await create(assessment, publicCreator)).status, 401);
  assert.equal(
    sql(
      "SELECT count(*) FROM public.live_sessions WHERE quiz_version_id = '" +
        version.id +
        "'",
    ),
    "1",
  );

  const endpoint = "/live-assessments/" + id;
  const origin = fixture.stack.baseUrl();
  const socketUrl = new URL("/api/v1" + endpoint + "/socket", origin);
  socketUrl.protocol = "ws:";
  const refusedLegacySocket = await new Promise<number>((resolve, reject) => {
    const socket = new WebSocket(socketUrl, {
      origin,
      headers: { Cookie: host.cookie },
      handshakeTimeout: 5000,
    });
    socket.once("open", () =>
      socket.send(JSON.stringify({ authorization: null })),
    );
    const deadline = setTimeout(() => {
      socket.terminate();
      reject(
        new Error("Formal socket kept a legacy authentication message alive"),
      );
    }, 5000);
    socket.once("error", (failure) => {
      clearTimeout(deadline);
      reject(failure);
    });
    socket.once("close", (code) => {
      clearTimeout(deadline);
      resolve(code);
    });
  });
  assert.equal(refusedLegacySocket, 1008);
  const join = (identity: { cookie: string }) =>
    api("/live-assessments/join", "POST", { pin }, identity);
  const joined = await Promise.all([
    join(learnerFirst),
    join(learnerSecond),
    join(secondLearner),
  ]);
  assert.deepEqual(
    joined.map(({ status }) => status),
    [200, 200, 200],
  );
  const [first, firstAgain, second] = await Promise.all(
    joined.map((response) => response.json()),
  );
  assert.deepEqual(firstAgain, first);
  assert.notEqual(first.attemptId, second.attemptId);
  assert.equal((await join(learnerWithNewerGrant)).status, 403);
  assert.equal((await join(publicCreator)).status, 401);
  assert.equal((await api("/live-sessions/join", "POST", { pin })).status, 403);
  assert.equal(
    (await api("/live-sessions/" + id, "GET", undefined, host)).status,
    403,
  );

  const command = (name: string, revision: number, identity = host) =>
    api(
      endpoint + "/commands",
      "POST",
      { command: name, expectedRevision: String(revision) },
      identity,
    );
  const answer = (
    identity: { cookie: string },
    questionId: string,
    option: string,
    openedRevision: number,
    key = randomUUID(),
  ) =>
    api(
      endpoint + "/answers",
      "POST",
      { questionId, answer: option, openedRevision },
      identity,
      { "Idempotency-Key": key },
    );
  async function snapshot(identity = host) {
    const result = await api(endpoint, "GET", undefined, identity);
    assert.equal(result.status, 200);
    return result.json();
  }
  async function transition(commandName: string, currentRevision: number) {
    const response = await command(commandName, currentRevision);
    assert.equal(response.status, 200, commandName);
    const room = await response.json();
    assert.equal(room.revision, currentRevision + 1);
    assertPrivate(room);
    return room;
  }

  const admissionOnly = await fixture.lobby();
  assert.equal(
    (
      await api(
        "/live-assessments/" + admissionOnly.id + "/commands",
        "POST",
        {
          command: "start",
          expectedRevision: "1",
        },
        host,
      )
    ).status,
    409,
  );
  assert.equal((await command("start", 1, learnerFirst)).status, 403);
  assert.equal((await answer(learnerFirst, "rating", "useful", 1)).status, 409);
  assertPrivate(await snapshot(learnerFirst));
  const running = await transition("start", 1);
  const firstQuestion = await transition("next_question", running.revision);
  assert.equal(firstQuestion.question.id, "rating");
  assert.equal((await command("end", firstQuestion.revision)).status, 409);
  assert.equal(
    (await command("next_question", firstQuestion.revision)).status,
    409,
  );
  assert.equal(
    (await command("release_results", firstQuestion.revision)).status,
    409,
  );
  assert.equal((await answer(learnerFirst, "rating", "useful", 1)).status, 409);

  const firstKey = randomUUID();
  const firstAnswer = await answer(
    learnerFirst,
    "rating",
    "useful",
    firstQuestion.question.openedRevision,
    firstKey,
  );
  assert.equal(firstAnswer.status, 200);
  const receipt = await firstAnswer.json();
  assert.match(receipt.receiptId, /^[a-f0-9-]{36}$/);
  assert.match(receipt.acceptedAt, /^\d{4}-\d\d-\d\dT/);
  assertPrivate(receipt);
  assert.equal(
    sql(
      `SELECT receipt_id FROM public.live_assessment_answers WHERE idempotency_key = '${firstKey}'`,
    ),
    receipt.receiptId,
  );
  const replay = await answer(
    learnerSecond,
    "rating",
    "useful",
    firstQuestion.question.openedRevision,
    firstKey,
  );
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), receipt);
  assert.equal(
    (
      await answer(
        learnerSecond,
        "rating",
        "not_useful",
        firstQuestion.question.openedRevision,
        firstKey,
      )
    ).status,
    409,
  );
  const secondAnswer = await answer(
    secondLearner,
    "rating",
    "not_useful",
    firstQuestion.question.openedRevision,
  );
  assert.equal(secondAnswer.status, 200);
  assertPrivate(await secondAnswer.json());

  const closedFirst = await transition(
    "close_question",
    firstQuestion.revision,
  );
  assert.equal(
    (
      await answer(
        learnerFirst,
        "rating",
        "useful",
        firstQuestion.question.openedRevision,
      )
    ).status,
    409,
  );
  const later = await transition("next_question", closedFirst.revision);
  assert.equal(later.question.id, "venue");
  const laterAnswer = await answer(
    learnerSecond,
    "venue",
    "not_useful",
    later.question.openedRevision,
  );
  assert.equal(laterAnswer.status, 200);
  assertPrivate(await laterAnswer.json());
  assertPrivate(await snapshot(learnerFirst));
  assertPrivate(await snapshot(secondLearner));

  const closedLast = await transition("close_question", later.revision);
  const racing = await Promise.all([
    command("end", closedLast.revision),
    command("release_results", closedLast.revision),
  ]);
  assert.deepEqual(
    racing.map(({ status }) => status),
    [200, 409],
  );
  const ended = await racing[0].json();
  assert.equal(ended.state, "ended");
  assertPrivate(ended);
  assertPrivate(await snapshot(learnerFirst));
  assertPrivate(await snapshot(secondLearner));

  const competingRelease = await Promise.all([
    command("release_results", ended.revision),
    command("release_results", ended.revision),
  ]);
  assert.deepEqual(
    competingRelease.map(({ status }) => status).sort(),
    [200, 409],
  );
  for (const result of competingRelease) assertPrivate(await result.json());
  const correct = await snapshot(learnerFirst);
  const repeat = await snapshot(learnerSecond);
  const incorrect = await snapshot(secondLearner);
  assert.deepEqual(correct.yourScore, { points: 2, maximum: 2 });
  assert.deepEqual(repeat.yourScore, correct.yourScore);
  assert.deepEqual(incorrect.yourScore, { points: 0, maximum: 2 });
  assertPrivate({ ...correct, yourScore: undefined });
  assertPrivate({ ...incorrect, yourScore: undefined });
  assertPrivate(await snapshot(host));

  assert.equal(
    sql(`
    SELECT string_agg(question_id || ':' || option_code || ':' || points || ':' || rule_version, '|' ORDER BY question_id, points)
    FROM public.live_assessment_answers WHERE session_id = '${id}'
  `),
    "rating:not_useful:0:formal_accuracy_v1|rating:useful:1:formal_accuracy_v1|venue:not_useful:1:formal_accuracy_v1",
  );
  assert.equal(
    sql(`
    SELECT count(*) || '|' || count(DISTINCT attempt_id) FROM public.live_assessment_answers WHERE session_id = '${id}'
  `),
    "3|2",
  );
  assert.equal(
    sql(`
    SELECT has_any_column_privilege('helpinsights_app', 'public.live_assessment_answers', 'SELECT, INSERT, UPDATE')
  `),
    "f",
  );

  sql(
    "UPDATE public.university_eligibility_grants SET expires_at = now() - interval '1 second' " +
      "WHERE policy_id = '" +
      fixture.policy +
      "' AND user_id = '" +
      fixture.learnerId +
      "'",
  );
  assert.equal(
    (await api(endpoint, "GET", undefined, learnerSecond)).status,
    403,
  );
  assert.equal(
    (await api(endpoint + "/attempt", "GET", undefined, learnerSecond)).status,
    403,
  );
});

test("a Formal presenter session expiring during the survey setup lock cannot create a lobby", async () => {
  const { stack, surveyId, version, hostSubject } = await formalFixture();
  const result = stack.compose(
    "run",
    "--rm",
    "--no-deps",
    "--entrypoint",
    "node",
    "migrate",
    "--input-type=module",
    "-e",
    `
    import assert from 'node:assert/strict';
    import { createHash, randomBytes } from 'node:crypto';
    import { request } from 'node:http';
    import { setTimeout as delay } from 'node:timers/promises';
    import pg from 'pg';
    const [origin, surveyId, quizVersionId, hostSubject] = process.argv.slice(1);
    assert.match(origin, /^http:\\/\\/127\\.0\\.0\\.1:\\d{1,5}$/);
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    const raw = randomBytes(32).toString('base64url');
    const cookie = '__Host-helpinsights-session=' + raw;
    const hash = createHash('sha256').update(raw).digest('hex');
    const blocker = await pool.connect();
    let opening;
    try {
      const { rows: [{ issued }] } = await blocker.query(
        "SELECT public.issue_university_session('http://oidc-simulator:3002', $1, decode($2, 'hex')) AS issued",
        [hostSubject, hash]
      );
      assert.equal(issued, true);
      await blocker.query(
        "UPDATE public.sessions SET expires_at = clock_timestamp() + interval '1200 milliseconds' WHERE token_hash = decode($1, 'hex')",
        [hash]
      );
      await blocker.query('BEGIN');
      const { rows: [{ pid }] } = await blocker.query('SELECT pg_backend_pid() AS pid');
      await blocker.query('SELECT 1 FROM public.surveys WHERE id = $1 FOR UPDATE', [surveyId]);
      const body = JSON.stringify({ mode: 'formal_assessment', surveyId, quizVersionId });
      opening = new Promise((resolve, reject) => {
        const open = request('http://app:3000/api/v1/live-sessions', {
          method: 'POST',
          headers: {
            Host: new URL(origin).host, Origin: origin, Cookie: cookie,
            'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body)
          }
        }, (response) => {
          response.resume();
          response.once('end', () => resolve({ status: response.statusCode }));
          response.once('error', reject);
        });
        open.on('error', reject);
        open.end(body);
      }).catch(failure => ({ failure }));
      let waitedWhileActive = false;
      const deadline = Date.now() + 10_000;
      for (;;) {
        const { rows: [state] } = await pool.query(
          "SELECT s.expires_at > clock_timestamp() AS active, EXISTS (" +
            "SELECT 1 FROM pg_stat_activity a WHERE a.usename = 'helpinsights_runtime' " +
            "AND $1::integer = ANY(pg_blocking_pids(a.pid))) AS blocked " +
            "FROM public.sessions s WHERE s.token_hash = decode($2, 'hex')",
          [pid, hash]
        );
        if (!state.active) {
          assert.equal(waitedWhileActive, true, 'the current presenter session reached the actual setup row lock');
          assert.equal(state.blocked, true, 'the row lock was held through the presenter deadline');
          break;
        }
        if (state.blocked) waitedWhileActive = true;
        assert.ok(Date.now() < deadline, 'PostgreSQL clock did not reach the presenter expiry');
        await delay(20);
      }
      await blocker.query('ROLLBACK');
      const response = await opening;
      if ('failure' in response) throw response.failure;
      const { rows: [{ count }] } = await pool.query(
        'SELECT count(*)::integer AS count FROM public.live_sessions WHERE quiz_version_id = $1',
        [quizVersionId]
      );
      assert.deepEqual({ status: response.status, rooms: count }, { status: 401, rooms: 0 });
      console.log('Expired Formal presenter refused after setup row lock');
    } finally {
      try {
        await blocker.query('ROLLBACK');
      } finally {
        blocker.release();
        await opening;
        await pool.end();
      }
    }
    `,
    stack.baseUrl(),
    surveyId,
    version.id,
    hostSubject,
  );
  assert.match(result, /Expired Formal presenter refused after setup row lock/);
});
