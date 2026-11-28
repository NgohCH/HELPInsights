import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { definition, surveyFixture } from "../fixtures/survey.ts";

test("one invitation admits one anonymous response to the pinned publication", async () => {
  const { stack, sql, workspace, retentionPolicy, ownerToken, outsiderToken } =
    surveyFixture();
  const api = stack.baseUrl() + "/api/v1";
  const owner = {
    Authorization: "Bearer " + ownerToken,
    "Content-Type": "application/json",
  };
  const outsider = { ...owner, Authorization: "Bearer " + outsiderToken };
  const created = await fetch(api + "/surveys", {
    method: "POST",
    headers: owner,
    body: JSON.stringify({
      workspaceId: workspace,
      title: definition.title,
      privacyMode: "anonymous",
      retentionPolicyId: retentionPolicy,
    }),
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const survey = api + "/surveys/" + id;
  const saved = await fetch(survey + "/draft", {
    method: "PUT",
    headers: { ...owner, "If-Match": created.headers.get("etag")! },
    body: JSON.stringify(definition),
  });
  assert.equal(saved.status, 200);
  const publish = (eligibilityMode: "open" | "invitation") =>
    fetch(survey + "/publish", {
      method: "POST",
      headers: owner,
      body: JSON.stringify({ eligibilityMode }),
    });
  const open = await publish("open");
  assert.equal(open.status, 201);
  const previous = await open.json();
  const published = await publish("invitation");
  assert.equal(published.status, 201, await published.clone().text());
  const version = await published.json();
  assert.equal(version.publicToken, undefined);
  assert.match(version.id, /^[0-9a-f-]{36}$/);
  assert.equal(
    (await fetch(api + "/public/s/" + previous.publicToken)).status,
    200,
  );
  assert.equal(
    sql(`
      SELECT count(*) FROM public.distributions d
      CROSS JOIN LATERAL public.resolve_collection_distribution(d.token_hash) r
      WHERE d.survey_version_id = '${version.id}'
    `),
    "0",
  );

  assert.equal(
    sql(`
      SELECT a.outcome FROM public.distributions d
      CROSS JOIN LATERAL public.accept_response(
        d.token_hash, d.survey_version_id, decode(repeat('0', 64), 'hex'),
        decode(repeat('1', 64), 'hex'),
        '[{"questionId":"rating","value":"useful"}]'::jsonb, false
      ) a
      WHERE d.survey_version_id = '${version.id}'
    `),
    "closed",
  );

  const issue = (surveyVersionId: string, headers = owner) =>
    fetch(survey + "/invitations", {
      method: "POST",
      headers,
      body: JSON.stringify({ surveyVersionId }),
    });
  assert.equal((await issue(version.id, outsider)).status, 404);
  assert.equal((await issue(previous.id)).status, 400);
  const invitation = await issue(version.id);
  assert.equal(invitation.status, 201);
  const { path, expiresAt } = await invitation.json();
  assert.match(path, /^\/invite#[A-Za-z0-9_-]{43}$/);
  assert.ok(Date.parse(expiresAt) > Date.now());
  const token = path.slice("/invite#".length);
  const guest = { "X-Survey-Invitation": token };
  const resolver = api + "/public/invitation";
  assert.equal((await fetch(resolver)).status, 404);
  assert.equal((await fetch(api + "/public/s/" + token)).status, 404);
  for (let read = 0; read < 2; read++) {
    const opened = await fetch(resolver, { headers: guest });
    assert.equal(opened.status, 200);
    assert.equal(opened.headers.get("cache-control"), "no-store");
    const view = await opened.json();
    assert.equal(view.surveyVersionId, version.id);
    assert.deepEqual(view.definition, definition);
    assert.ok(!JSON.stringify(view).includes(token));
  }

  const answers = [{ questionId: "rating", value: "useful" }];
  const key = randomUUID();
  const submit = (
    retryKey: string,
    id: string,
    values = answers,
    invitationToken = token,
  ) =>
    fetch(resolver + "/responses", {
      method: "POST",
      headers: {
        "X-Survey-Invitation": invitationToken,
        "Content-Type": "application/json",
        "Idempotency-Key": retryKey,
      },
      body: JSON.stringify({ surveyVersionId: id, answers: values }),
    });
  assert.equal((await submit(key, previous.id)).status, 400);
  assert.equal((await submit(key, version.id, [])).status, 400);
  const concurrent = await Promise.all([
    submit(key, version.id),
    submit(key, version.id),
  ]);
  assert.deepEqual(concurrent.map(({ status }) => status).sort(), [200, 201]);
  const receipt = await concurrent.find(({ status }) => status === 201)!.json();
  const replay = concurrent.find(({ status }) => status === 200)!;
  assert.deepEqual(await replay.json(), receipt);
  assert.equal(
    (
      await submit(key, version.id, [
        { questionId: "rating", value: "not_useful" },
      ])
    ).status,
    409,
  );
  assert.equal((await submit(randomUUID(), version.id)).status, 404);
  assert.equal((await fetch(resolver, { headers: guest })).status, 404);
  assert.deepEqual(
    JSON.parse(
      sql(
        `SELECT jsonb_agg(answers) FROM public.responses WHERE survey_version_id = '${version.id}'`,
      ),
    ),
    [answers],
  );
  const responseColumns = sql(`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'responses'
    ORDER BY ordinal_position
  `);
  assert.doesNotMatch(responseColumns, /invite|recipient|token|user_id/i);

  const report = survey + "/analytics?surveyVersionId=" + version.id;
  assert.equal((await fetch(report)).status, 401);
  assert.equal((await fetch(report, { headers: outsider })).status, 404);
  const result = await fetch(report, { headers: owner });
  assert.equal(result.status, 200);
  const summary = await result.json();
  assert.equal(summary.responseCount, 1);
  assert.deepEqual(summary.questions, [
    {
      questionId: "rating",
      title: "How useful was the workshop?",
      suppressed: true,
      categories: [],
    },
  ]);

  assert.equal(
    sql(`
      SELECT concat_ws(',',
        has_any_column_privilege('helpinsights_app', 'public.survey_invitations', 'SELECT,INSERT,UPDATE'),
        has_table_privilege('helpinsights_app', 'public.survey_invitations', 'DELETE,TRUNCATE'),
        has_function_privilege('helpinsights_app', 'public.accept_response_internal(bytea,uuid,bytea,bytea,jsonb)', 'EXECUTE'),
        has_function_privilege('helpinsights_app', 'public.resolve_distribution(bytea)', 'EXECUTE')
      )
    `),
    "f,f,f,f",
  );

  const secondLink = await issue(version.id);
  assert.equal(secondLink.status, 201);
  const secondToken = (await secondLink.json()).path.slice("/invite#".length);
  assert.equal(
    (await submit(key, version.id, answers, secondToken)).status,
    409,
  );
  const race = await Promise.all([
    submit(randomUUID(), version.id, answers, secondToken),
    submit(randomUUID(), version.id, answers, secondToken),
  ]);
  assert.deepEqual(race.map(({ status }) => status).sort(), [201, 404]);
  assert.equal(
    sql(
      `SELECT count(*) FROM public.responses WHERE survey_version_id = '${version.id}'`,
    ),
    "2",
  );

  const outstanding = await issue(version.id);
  assert.equal(outstanding.status, 201);
  const outstandingToken = (await outstanding.json()).path.slice(
    "/invite#".length,
  );
  const next = await publish("invitation");
  assert.equal(next.status, 201);
  const nextVersion = await next.json();
  assert.equal((await issue(version.id)).status, 400);
  assert.equal(
    (await submit(randomUUID(), nextVersion.id, answers, outstandingToken))
      .status,
    400,
  );
  const oldLink = await fetch(resolver, {
    headers: { "X-Survey-Invitation": outstandingToken },
  });
  assert.equal(oldLink.status, 200);
  assert.equal((await oldLink.json()).surveyVersionId, version.id);
  const closing = await fetch(survey + "/close", {
    method: "POST",
    headers: owner,
  });
  assert.equal(closing.status, 200);
  assert.equal(
    (await submit(randomUUID(), version.id, answers, outstandingToken)).status,
    404,
  );
  assert.equal((await submit(key, version.id)).status, 404);
});
