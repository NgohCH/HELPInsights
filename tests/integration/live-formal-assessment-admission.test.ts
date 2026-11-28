import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { formalFixture } from "../fixtures/live-formal-assessment.ts";

test("Formal Assessment creation pins the latest exact workspace policy and rejects alternative host identities", async () => {
  const fixture = await formalFixture();
  const {
    api,
    lobby,
    open,
    outsider,
    publicCreator,
    publish,
    sql,
    version,
    policy,
    surveyId,
    ownerToken,
  } = fixture;
  const { id, pin } = await lobby();
  assert.equal(
    sql(`SELECT r.mode, r.quiz_version_id, a.university_policy_id
         FROM public.live_sessions r JOIN public.live_assessment_rooms a ON a.session_id = r.id
         WHERE r.id = '${id}'`),
    "formal_assessment|" + version.id + "|" + policy,
  );
  assert.equal((await open(version.id, outsider)).status, 403);
  assert.equal((await open(version.id, publicCreator)).status, 401);
  assert.equal(
    (await open(version.id, null, { Authorization: "Bearer " + ownerToken }))
      .status,
    403,
  );
  assert.equal((await api("/live-sessions/join", "POST", { pin })).status, 403);

  const publicVersion = await publish();
  assert.equal((await open(version.id)).status, 409);
  assert.equal((await open(publicVersion.id)).status, 403);

  const latest = await publish(fixture.newerPolicy);
  sql(
    `UPDATE public.university_eligibility_policies SET withdrawn_at = now() WHERE id = '${fixture.newerPolicy}'`,
  );
  assert.equal((await open(latest.id)).status, 403);
  assert.equal(
    sql(`SELECT count(*) FROM public.live_sessions r
         JOIN public.survey_versions v ON v.id = r.quiz_version_id WHERE v.survey_id = '${surveyId}'`),
    "1",
  );
});

test("two current University sessions share one admitted attempt and both remain subject to its pinned grant", async () => {
  const fixture = await formalFixture();
  const {
    api,
    lobby,
    learnerId,
    learnerFirst,
    learnerSecond,
    learnerWithNewerGrant,
    outsider,
    publicCreator,
    policy,
    version,
    sql,
  } = fixture;
  const { id, pin } = await lobby();
  const join = (identity?: { cookie: string }, suppliedPin = pin) =>
    api("/live-assessments/join", "POST", { pin: suppliedPin }, identity);
  const lookup = (identity?: { cookie: string }) =>
    api("/live-assessments/" + id + "/attempt", "GET", undefined, identity);
  const wrongPin = pin === "00000000" ? "00000001" : "00000000";

  assert.equal((await join()).status, 401);
  assert.equal((await join(publicCreator)).status, 401);
  assert.equal((await join(learnerFirst, wrongPin)).status, 403);
  assert.equal((await join(learnerWithNewerGrant)).status, 403);
  assert.equal((await join(outsider)).status, 403);
  assert.equal((await lookup()).status, 401);
  assert.equal((await lookup(learnerWithNewerGrant)).status, 403);
  assert.equal(
    sql(
      `SELECT count(*) FROM public.live_assessment_attempts WHERE session_id = '${id}'`,
    ),
    "0",
  );

  const admitted = await Promise.all([join(learnerFirst), join(learnerSecond)]);
  assert.deepEqual(
    admitted.map(({ status }) => status),
    [200, 200],
  );
  const [first, second] = await Promise.all(
    admitted.map((response) => response.json()),
  );
  assert.deepEqual(second, first);
  assert.deepEqual(Object.keys(first).sort(), ["attemptId", "roomId"]);
  assert.equal(first.roomId, id);
  assert.match(first.attemptId, /^[a-f0-9-]{36}$/);
  assert.equal(
    sql(
      `SELECT id, user_id FROM public.live_assessment_attempts WHERE session_id = '${id}'`,
    ),
    first.attemptId + "|" + learnerId,
  );
  assert.equal(
    (await api("/live-sessions/" + id, "GET", undefined, learnerFirst)).status,
    403,
  );

  sql(
    `UPDATE public.live_sessions SET pin_expires_at = now() - interval '1 second' WHERE id = '${id}'`,
  );
  assert.equal((await join(learnerSecond)).status, 403);
  assert.deepEqual(await (await lookup(learnerSecond)).json(), first);

  // This admission-only slice uses a trusted fixture to leave the lobby.
  sql(`
    UPDATE public.live_sessions SET state = 'running', revision = 2,
      pin_expires_at = now() + interval '1 minute' WHERE id = '${id}';
    SET ROLE helpinsights_identity;
    SELECT public.revoke_university_session(decode('${learnerFirst.hash}', 'hex'));
  `);
  assert.equal((await join(learnerSecond)).status, 403);
  assert.equal((await lookup(learnerFirst)).status, 401);
  const rejoined = await lookup(learnerSecond);
  assert.equal(rejoined.status, 200);
  assert.deepEqual(await rejoined.json(), first);
  assert.equal((await lookup(outsider)).status, 403);

  const ordinary = await api(
    "/public/s/" + version.publicToken + "/responses",
    "POST",
    {
      surveyVersionId: version.id,
      answers: [
        { questionId: "rating", value: "useful" },
        { questionId: "venue", value: "not_useful" },
      ],
    },
    learnerSecond,
    { "Idempotency-Key": randomUUID() },
  );
  assert.equal(ordinary.status, 201);
  sql(`
    UPDATE public.university_eligibility_grants SET expires_at = now() - interval '1 second'
    WHERE policy_id = '${policy}' AND user_id = '${learnerId}';
  `);
  assert.equal((await lookup(learnerSecond)).status, 403);
  sql(`
    UPDATE public.university_eligibility_grants SET expires_at = now() + interval '1 hour'
    WHERE policy_id = '${policy}' AND user_id = '${learnerId}';
  `);
  assert.deepEqual(await (await lookup(learnerSecond)).json(), first);
  sql(`
    DELETE FROM public.university_eligibility_grants
    WHERE policy_id = '${policy}' AND user_id = '${learnerId}';
  `);
  assert.equal((await lookup(learnerSecond)).status, 403);
  assert.equal(
    sql(
      `SELECT count(*) FROM public.live_assessment_attempts WHERE session_id = '${id}'`,
    ),
    "1",
  );
  assert.equal(
    sql(`SELECT has_any_column_privilege('helpinsights_app', 'public.live_assessment_attempts', 'SELECT, INSERT, UPDATE')
            OR has_table_privilege('helpinsights_app', 'public.live_assessment_attempts', 'DELETE, TRUNCATE')`),
    "f",
  );
});
