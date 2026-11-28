import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { universityResearchAuthor } from "../fixtures/research-consent.ts";
import { definition, surveyFixture } from "../fixtures/survey.ts";

type Publication = { id: string; publicToken: string };
const maxMessage = "This survey has reached its response limit";
const mismatchMessage = "This submission key was used with different answers";

async function setup() {
  const fixture = surveyFixture();
  const api = fixture.stack.baseUrl() + "/api/v1";
  const author = {
    Authorization: "Bearer " + fixture.ownerToken,
    "Content-Type": "application/json",
    Connection: "close",
  };
  const created = await fetch(api + "/surveys", {
    method: "POST",
    headers: author,
    body: JSON.stringify({
      workspaceId: fixture.workspace,
      title: definition.title,
      privacyMode: "anonymous",
      retentionPolicyId: fixture.retentionPolicy,
    }),
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.match(id, /^[a-f0-9-]{36}$/);
  const endpoint = api + "/surveys/" + id;
  const draft = await fetch(endpoint + "/draft", {
    method: "PUT",
    headers: { ...author, "If-Match": created.headers.get("etag")! },
    body: JSON.stringify(definition),
  });
  assert.equal(draft.status, 200);
  const publish = (body: object, identity: Record<string, string> = author) =>
    fetch(endpoint + "/publish", {
      method: "POST",
      headers: {
        ...identity,
        Connection: "close",
        "If-Match": draft.headers.get("etag")!,
      },
      body: JSON.stringify(body),
    });
  const submit = (version: Publication, key = randomUUID(), value = "useful") =>
    fetch(api + "/public/s/" + version.publicToken + "/responses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Connection: "close",
        "Idempotency-Key": key,
      },
      body: JSON.stringify({
        surveyVersionId: version.id,
        answers: [{ questionId: "rating", value }],
      }),
    });
  const count = (version: Publication) =>
    fixture.sql(
      `SELECT count(*) FROM public.responses WHERE survey_version_id = '${version.id}'`,
    );
  const read = (version: Publication) =>
    fetch(api + "/public/s/" + version.publicToken, {
      headers: { Connection: "close" },
    });
  return { ...fixture, id, publish, submit, count, read };
}

async function conflict(response: Response, expectedMessage: string) {
  assert.equal(response.status, 409);
  const { requestId, ...body } = await response.json();
  assert.match(requestId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(body, { code: "CONFLICT", message: expectedMessage });
}

test("a public publication cap atomically admits two new responses and preserves their exact retries", async () => {
  const { publish, submit, count, read, sql } = await setup();
  const published = await publish({ responseLimit: 2 });
  assert.equal(
    published.status,
    201,
    "an ordinary publication accepts a response limit",
  );
  const original: Publication = await published.json();
  assert.match(original.id, /^[a-f0-9-]{36}$/);

  const keys = Array.from({ length: 12 }, () => randomUUID());
  const attempts = await Promise.all(keys.map((key) => submit(original, key)));
  const accepted = attempts.flatMap((response, index) =>
    response.status === 201 ? [{ response, key: keys[index] }] : [],
  );
  assert.equal(accepted.length, 2);
  for (const response of attempts)
    if (response.status !== 201) await conflict(response, maxMessage);
  assert.equal(count(original), "2");

  const [{ response, key }] = accepted;
  const receipt = await response.json();
  assert.match(receipt.receiptId, /^[a-f0-9-]{36}$/);
  assert.ok(Number.isFinite(Date.parse(receipt.acceptedAt)));
  assert.deepEqual(Object.keys(receipt).sort(), ["acceptedAt", "receiptId"]);
  assert.equal(
    sql(`SELECT answers->0->>'value' FROM public.responses
      WHERE id = '${receipt.receiptId}' AND survey_version_id = '${original.id}'`),
    "useful",
  );
  const replay = await submit(original, key);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), receipt);
  await conflict(await submit(original, key, "not_useful"), mismatchMessage);
  await conflict(await submit(original), maxMessage);
  // The unchanged ordinary database entry point must raise, not return a successful row to an older app.
  sql(`
    DO $cap_probe$
    BEGIN
      PERFORM accepted.outcome
      FROM public.distributions d
      CROSS JOIN LATERAL public.accept_response(
        d.token_hash, d.survey_version_id, decode(repeat('a', 64), 'hex'),
        decode(repeat('b', 64), 'hex'), '[{"questionId":"rating","value":"useful"}]'::jsonb, false
      ) accepted
      WHERE d.survey_version_id = '${original.id}';
      RAISE EXCEPTION 'Full publication returned an outcome through the legacy entry point';
    EXCEPTION WHEN SQLSTATE 'P0401' THEN NULL;
    END $cap_probe$;
  `);

  const newer = await publish({ eligibilityMode: "open", responseLimit: 1 });
  assert.equal(newer.status, 201);
  const later: Publication = await newer.json();
  assert.match(later.id, /^[a-f0-9-]{36}$/);
  assert.notEqual(later.id, original.id);
  const laterResponse = await submit(later, key, "not_useful");
  assert.equal(laterResponse.status, 201);
  assert.notEqual((await laterResponse.json()).receiptId, receipt.receiptId);
  await conflict(await submit(later), maxMessage);
  const oldReplay = await submit(original, key);
  assert.equal(oldReplay.status, 200);
  assert.deepEqual(await oldReplay.json(), receipt);
  await conflict(await submit(original), maxMessage);
  assert.equal(count(original), "2");
  assert.equal(count(later), "1");

  const opened = await read(original);
  assert.equal(opened.status, 200);
  assert.deepEqual(await opened.json(), {
    surveyVersionId: original.id,
    definition,
  });
  assert.equal(
    sql(`
      SELECT string_agg(response_limit || ':' || accepted_count, ',' ORDER BY response_limit DESC)
      FROM public.publication_response_caps
      WHERE survey_version_id IN ('${original.id}', '${later.id}')
    `),
    "2:2,1:1",
  );
  assert.equal(
    sql(`
      SELECT has_any_column_privilege('helpinsights_app', 'public.publication_response_caps', 'SELECT, INSERT, UPDATE'),
             has_table_privilege('helpinsights_app', 'public.publication_response_caps', 'DELETE, TRUNCATE')
    `),
    "f|f",
  );
});

test("invalid caps and incompatible audiences leave the saved draft unpublished", async () => {
  const fixture = await setup();
  const { id, publish, sql, workspace } = fixture;
  const university = universityResearchAuthor(fixture);
  const policy = randomUUID();
  sql(`INSERT INTO public.university_eligibility_policies
    (id, workspace_id, code, version, approved_at)
    VALUES ('${policy}', '${workspace}', 'synthetic-response-limit', 1, now())`);
  const restricted = [
    { eligibilityMode: "university", universityPolicyId: policy },
    { eligibilityMode: "invitation" },
    { eligibilityMode: "open", researchConsent: "synthetic" },
  ];
  for (const responseLimit of [0, -1, 1.5, 10_001, "2", null, true]) {
    assert.equal((await publish({ responseLimit })).status, 400);
  }
  for (const publication of restricted) {
    assert.equal(
      (await publish({ ...publication, responseLimit: 2 }, university)).status,
      400,
    );
  }
  assert.equal(
    sql(`SELECT status, (SELECT count(*) FROM public.survey_versions WHERE survey_id = '${id}')
      FROM public.surveys WHERE id = '${id}'`),
    "draft|0",
  );

  // Each restriction is independently available to this author without a cap.
  for (const publication of restricted) {
    assert.equal((await publish(publication, university)).status, 201);
  }
  assert.equal((await publish({ responseLimit: 10_000 })).status, 201);
});

test("capped registration respects the app role's approved public creator workspace", async () => {
  const { id, workspace, outside, sql } = await setup();
  const actor = sql(`SELECT user_id FROM public.workspace_memberships
    WHERE workspace_id = '${workspace}' AND role = 'owner'`);
  assert.match(actor, /^[a-f0-9-]{36}$/);
  const version = randomUUID();
  const tokenHash = randomUUID().replaceAll("-", "").repeat(2);

  assert.equal(
    sql(`
      BEGIN;
      INSERT INTO public.workspace_memberships (workspace_id, user_id, role)
      VALUES ('${outside}', '${actor}', 'editor');
      SET LOCAL ROLE helpinsights_app;
      SET LOCAL helpinsights.actor_id = '${actor}';
      SET LOCAL helpinsights.public_creator_workspace = '${workspace}';
      INSERT INTO public.survey_versions (id, survey_id, version, definition, hash)
      SELECT '${version}', id, 1, draft, repeat('0', 64)
      FROM public.surveys WHERE id = '${id}';
      SET LOCAL helpinsights.public_creator_workspace = '${outside}';
      SELECT public.register_capped_publication(decode('${tokenHash}', 'hex'), '${version}', 1);
      SET LOCAL helpinsights.public_creator_workspace = '${workspace}';
      SELECT public.register_capped_publication(decode('${tokenHash}', 'hex'), '${version}', 1);
      SELECT public.register_capped_publication(decode('${tokenHash}', 'hex'), '${version}', 2);
      ROLLBACK;
    `)
      .split(/\r?\n/)
      .join("|"),
    "f|t|f",
  );
});
