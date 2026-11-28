import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { pollDefinition } from "../fixtures/live-poll.ts";
import { surveyFixture } from "../fixtures/survey.ts";

const universityIssuer = "http://oidc-simulator:3002";
const publicIssuer = "http://public-oidc-simulator:3002";

function browserSession(
  cookieName:
    "__Host-helpinsights-session" | "__Host-helpinsights-public-session",
) {
  const raw = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(raw).digest("hex");
  return { cookie: cookieName + "=" + raw, hash };
}

async function formalFixture() {
  const source = surveyFixture();
  const { sql, workspace, outside, retentionPolicy } = source;
  const base = source.stack.baseUrl();
  const ownerId = sql(
    `SELECT user_id FROM public.workspace_memberships WHERE workspace_id = '${workspace}' AND role = 'owner'`,
  );
  const outsiderId = sql(
    `SELECT user_id FROM public.workspace_memberships WHERE workspace_id = '${outside}' AND role = 'owner'`,
  );
  const learnerId = randomUUID();
  const newerGrantId = randomUUID();
  const publicUserId = randomUUID();
  const hostSubject = randomUUID();
  const learnerSubject = randomUUID();
  const newerGrantSubject = randomUUID();
  const outsiderSubject = randomUUID();
  const publicSubject = randomUUID();
  const university = () => browserSession("__Host-helpinsights-session");
  const host = university();
  const learnerFirst = university();
  const learnerSecond = university();
  const learnerWithNewerGrant = university();
  const outsider = university();
  const publicCreator = browserSession("__Host-helpinsights-public-session");
  const policy = randomUUID();
  const newerPolicy = randomUUID();
  const foreignPolicy = randomUUID();
  const universityIssue = (subject: string, { hash }: { hash: string }) =>
    `SELECT public.issue_university_session('${universityIssuer}', '${subject}', decode('${hash}', 'hex'));`;

  const issued = sql(`
    INSERT INTO public.users (id, display_name) VALUES
      ('${learnerId}', 'Synthetic formal learner'),
      ('${newerGrantId}', 'Synthetic learner with a newer grant'),
      ('${publicUserId}', 'Synthetic public creator');
    INSERT INTO public.institutional_principal_bindings (issuer, subject, user_id) VALUES
      ('${universityIssuer}', '${hostSubject}', '${ownerId}'),
      ('${universityIssuer}', '${learnerSubject}', '${learnerId}'),
      ('${universityIssuer}', '${newerGrantSubject}', '${newerGrantId}'),
      ('${universityIssuer}', '${outsiderSubject}', '${outsiderId}');
    INSERT INTO public.university_eligibility_policies (id, workspace_id, code, version, approved_at) VALUES
      ('${policy}', '${workspace}', 'synthetic-assessment', 1, now()),
      ('${newerPolicy}', '${workspace}', 'synthetic-assessment', 2, now()),
      ('${foreignPolicy}', '${outside}', 'synthetic-assessment', 1, now());
    INSERT INTO public.university_eligibility_grants (policy_id, user_id, expires_at) VALUES
      ('${policy}', '${learnerId}', now() + interval '1 hour'),
      ('${newerPolicy}', '${newerGrantId}', now() + interval '1 hour'),
      ('${foreignPolicy}', '${outsiderId}', now() + interval '1 hour');
    INSERT INTO public.system_administrators (user_id) VALUES ('${ownerId}');
    INSERT INTO public.workspace_memberships (workspace_id, user_id, role)
      VALUES ('${workspace}', '${publicUserId}', 'editor');
    INSERT INTO public.public_creator_approvals (issuer, subject, user_id, workspace_id, approved_by)
      VALUES ('${publicIssuer}', '${publicSubject}', '${publicUserId}', '${workspace}', '${ownerId}');
    SET ROLE helpinsights_identity;
    ${universityIssue(hostSubject, host)}
    ${universityIssue(learnerSubject, learnerFirst)}
    ${universityIssue(learnerSubject, learnerSecond)}
    ${universityIssue(newerGrantSubject, learnerWithNewerGrant)}
    ${universityIssue(outsiderSubject, outsider)}
    SELECT public.issue_public_creator_session(
      '${publicIssuer}', '${publicSubject}', decode('${publicCreator.hash}', 'hex')
    );
  `);
  assert.deepEqual(issued.split(/\r?\n/), ["t", "t", "t", "t", "t", "t"]);

  function api(
    path: string,
    method = "GET",
    body?: object,
    identity?: { cookie: string },
    headers?: Record<string, string>,
  ) {
    return fetch(base + "/api/v1" + path, {
      method,
      headers: {
        Origin: base,
        Connection: "close",
        ...(body && { "Content-Type": "application/json" }),
        ...(identity && { Cookie: identity.cookie }),
        ...headers,
      },
      body: body && JSON.stringify(body),
    });
  }

  const created = await api(
    "/surveys",
    "POST",
    {
      workspaceId: workspace,
      retentionPolicyId: retentionPolicy,
      title: pollDefinition.title,
      privacyMode: "anonymous",
    },
    host,
  );
  assert.equal(created.status, 201);
  const { id: surveyId } = await created.json();
  const survey = "/surveys/" + surveyId;
  const draft = await api(survey + "/draft", "PUT", pollDefinition, host, {
    "If-Match": created.headers.get("etag")!,
  });
  assert.equal(draft.status, 200);
  async function publish(universityPolicyId?: string) {
    const response = await api(
      survey + "/publish",
      "POST",
      universityPolicyId
        ? { eligibilityMode: "university", universityPolicyId }
        : { eligibilityMode: "open" },
      host,
      { "If-Match": draft.headers.get("etag")! },
    );
    assert.equal(response.status, 201);
    return (await response.json()) as { id: string; publicToken: string };
  }

  const version = await publish(policy);
  const open = (
    quizVersionId = version.id,
    identity: { cookie: string } | null = host,
    headers?: Record<string, string>,
  ) =>
    api(
      "/live-sessions",
      "POST",
      { quizVersionId, surveyId, mode: "formal_assessment" },
      identity ?? undefined,
      headers,
    );
  async function lobby() {
    const response = await open();
    assert.equal(
      response.status,
      201,
      "a verified University owner can open an eligible Formal Assessment",
    );
    const { id, pin, mode } = await response.json();
    assert.match(id, /^[a-f0-9-]{36}$/);
    assert.match(pin, /^[0-9]{8}$/);
    assert.equal(mode, "formal_assessment");
    return { id, pin } as { id: string; pin: string };
  }

  return {
    ...source,
    api,
    host,
    learnerId,
    learnerFirst,
    learnerSecond,
    learnerWithNewerGrant,
    outsider,
    publicCreator,
    policy,
    newerPolicy,
    version,
    surveyId,
    publish,
    open,
    lobby,
  };
}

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
