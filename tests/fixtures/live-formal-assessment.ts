import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { pollDefinition } from "./live-poll.ts";
import { surveyFixture } from "./survey.ts";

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

export async function formalFixture(title = pollDefinition.title) {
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
  const secondLearnerId = randomUUID();
  const newerGrantId = randomUUID();
  const publicUserId = randomUUID();
  const hostSubject = randomUUID();
  const learnerSubject = randomUUID();
  const secondLearnerSubject = randomUUID();
  const newerGrantSubject = randomUUID();
  const outsiderSubject = randomUUID();
  const publicSubject = randomUUID();
  const university = () => browserSession("__Host-helpinsights-session");
  const host = university();
  const learnerFirst = university();
  const learnerSecond = university();
  const secondLearner = university();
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
      ('${secondLearnerId}', 'Second synthetic Formal learner'),
      ('${newerGrantId}', 'Synthetic learner with a newer grant'),
      ('${publicUserId}', 'Synthetic public creator');
    INSERT INTO public.institutional_principal_bindings (issuer, subject, user_id) VALUES
      ('${universityIssuer}', '${hostSubject}', '${ownerId}'),
      ('${universityIssuer}', '${learnerSubject}', '${learnerId}'),
      ('${universityIssuer}', '${secondLearnerSubject}', '${secondLearnerId}'),
      ('${universityIssuer}', '${newerGrantSubject}', '${newerGrantId}'),
      ('${universityIssuer}', '${outsiderSubject}', '${outsiderId}');
    INSERT INTO public.university_eligibility_policies (id, workspace_id, code, version, approved_at) VALUES
      ('${policy}', '${workspace}', 'synthetic-assessment', 1, now()),
      ('${newerPolicy}', '${workspace}', 'synthetic-assessment', 2, now()),
      ('${foreignPolicy}', '${outside}', 'synthetic-assessment', 1, now());
    INSERT INTO public.university_eligibility_grants (policy_id, user_id, expires_at) VALUES
      ('${policy}', '${learnerId}', now() + interval '1 hour'),
      ('${policy}', '${secondLearnerId}', now() + interval '1 hour'),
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
    ${universityIssue(secondLearnerSubject, secondLearner)}
    ${universityIssue(newerGrantSubject, learnerWithNewerGrant)}
    ${universityIssue(outsiderSubject, outsider)}
    SELECT public.issue_public_creator_session(
      '${publicIssuer}', '${publicSubject}', decode('${publicCreator.hash}', 'hex')
    );
  `);
  assert.deepEqual(issued.split(/\r?\n/), ["t", "t", "t", "t", "t", "t", "t"]);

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
      title,
      privacyMode: "anonymous",
    },
    host,
  );
  assert.equal(created.status, 201);
  const { id: surveyId } = await created.json();
  const survey = "/surveys/" + surveyId;
  const draft = await api(
    survey + "/draft",
    "PUT",
    { ...pollDefinition, title },
    host,
    {
      "If-Match": created.headers.get("etag")!,
    },
  );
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
    ownerId,
    hostSubject,
    secondLearnerId,
    newerGrantId,
    secondLearner,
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
