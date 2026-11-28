import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { surveyFixture } from "../fixtures/survey.ts";

test("published Matrix validates complete row mappings and reports only privacy-filtered answered counts", async () => {
  const { stack, sql, workspace, retentionPolicy, ownerToken, outsiderToken } =
    surveyFixture();
  const api = stack.baseUrl() + "/api/v1";
  const author = {
    Authorization: "Bearer " + ownerToken,
    "Content-Type": "application/json",
    Connection: "close",
  };
  const title = "Synthetic facilities ratings";
  const created = await fetch(api + "/surveys", {
    method: "POST",
    headers: author,
    body: JSON.stringify({
      workspaceId: workspace,
      retentionPolicyId: retentionPolicy,
      title,
      privacyMode: "anonymous",
    }),
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const survey = api + "/surveys/" + id;
  const saved = await fetch(survey + "/draft", {
    method: "PUT",
    headers: { ...author, "If-Match": created.headers.get("etag")! },
    body: JSON.stringify({
      schemaVersion: "1",
      title,
      pages: [
        {
          id: "first",
          questions: [
            {
              id: "matrix_q",
              code: "facilities",
              title: "Rate the facilities",
              type: "matrix",
              required: false,
              rows: [
                { code: "room", label: "Workshop room" },
                { code: "help", label: "Help desk" },
              ],
              options: [
                { code: "good", label: "Good" },
                { code: "fair", label: "Fair" },
              ],
            },
          ],
        },
      ],
    }),
  });
  assert.equal(saved.status, 200, await saved.text());

  async function publish() {
    const response = await fetch(survey + "/publish", {
      method: "POST",
      headers: author,
    });
    assert.equal(response.status, 201);
    return (await response.json()) as { id: string; publicToken: string };
  }
  const version = await publish();
  const responses = api + "/public/s/" + version.publicToken + "/responses";
  const submit = (value?: unknown, key = randomUUID()) =>
    fetch(responses, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": key,
        Connection: "close",
      },
      body: JSON.stringify({
        surveyVersionId: version.id,
        answers: value === undefined ? [] : [{ questionId: "matrix_q", value }],
      }),
    });
  for (const value of [
    { room: "good" },
    { room: "good", other: "fair" },
    { room: "good", help: "unknown" },
    { room: "good", help: ["fair"] },
    ["good", "fair"],
  ])
    assert.equal((await submit(value)).status, 400);
  assert.equal(
    sql(
      `SELECT count(*) FROM public.responses WHERE survey_version_id = '${version.id}'`,
    ),
    "0",
  );

  const analytics = survey + "/analytics";
  async function report(versionId: string) {
    const response = await fetch(analytics + "?surveyVersionId=" + versionId, {
      headers: author,
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.surveyVersionId, versionId);
    return body;
  }
  const hidden = {
    questionId: "matrix_q",
    title: "Rate the facilities",
    suppressed: true,
    categories: [],
  };
  const key = randomUUID();
  const responseValue = { room: "good", help: "fair" };
  const accepted = await submit(responseValue, key);
  assert.equal(accepted.status, 201);
  const replay = await submit({ help: "fair", room: "good" }, key);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), await accepted.json());
  assert.equal((await submit({ room: "good", help: "good" }, key)).status, 409);
  assert.deepEqual(
    JSON.parse(
      sql(
        `SELECT answers FROM public.responses WHERE survey_version_id = '${version.id}'`,
      ),
    ),
    [{ questionId: "matrix_q", value: responseValue }],
  );
  assert.deepEqual((await report(version.id)).questions, [hidden]);

  for (let index = 0; index < 4; index++)
    assert.equal((await submit({ room: "fair", help: "good" })).status, 201);
  const visible = { ...hidden, suppressed: false, count: 5 };
  assert.deepEqual((await report(version.id)).questions, [visible]);
  assert.equal((await submit({})).status, 201);
  assert.deepEqual((await report(version.id)).questions, [hidden]);
  for (let index = 0; index < 4; index++)
    assert.equal((await submit()).status, 201);
  assert.equal(
    sql(
      `SELECT count(*) FROM public.responses WHERE survey_version_id = '${version.id}' AND answers = '[]'::jsonb`,
    ),
    "5",
  );

  const later = await publish();
  const older = await report(version.id);
  assert.equal(older.responseCount, 10);
  assert.deepEqual(older.questions, [visible]);
  assert.equal((await report(later.id)).responseCount, 0);
  assert.equal((await fetch(analytics)).status, 401);
  assert.equal(
    (
      await fetch(analytics, {
        headers: { Authorization: "Bearer " + outsiderToken },
      })
    ).status,
    404,
  );
});
