import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { surveyFixture } from "../fixtures/survey.ts";

test("an ordinary published ranking preserves unique ordered choices and keeps results privacy scoped", async () => {
  const { stack, sql, workspace, retentionPolicy, ownerToken, outsiderToken } =
    surveyFixture();
  const api = stack.baseUrl() + "/api/v1";
  const author = {
    Authorization: "Bearer " + ownerToken,
    "Content-Type": "application/json",
    Connection: "close",
  };
  const title = "Synthetic facility priorities";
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
  const { id: surveyId } = await created.json();
  const endpoint = api + "/surveys/" + surveyId;
  const saved = await fetch(endpoint + "/draft", {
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
              id: "ranking",
              code: "facility",
              type: "ranking",
              title: "Rank the facilities",
              required: false,
              options: [
                { code: "gym", label: "Gym" },
                { code: "library", label: "Library" },
                { code: "cafe", label: "Café" },
              ],
            },
          ],
        },
      ],
    }),
  });
  assert.equal(saved.status, 200, await saved.text());
  async function publish() {
    const response = await fetch(endpoint + "/publish", {
      method: "POST",
      headers: author,
    });
    assert.equal(response.status, 201);
    return (await response.json()) as { id: string; publicToken: string };
  }

  const version = await publish();
  const publicResponse =
    api + "/public/s/" + version.publicToken + "/responses";
  const submit = (value: unknown, key = randomUUID()) =>
    fetch(publicResponse, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": key,
        Connection: "close",
      },
      body: JSON.stringify({
        surveyVersionId: version.id,
        answers: value === undefined ? [] : [{ questionId: "ranking", value }],
      }),
    });

  for (const invalid of [
    ["gym"],
    ["gym", "cafe", "gym"],
    ["gym", "cafe", "other"],
    "gym",
  ])
    assert.equal((await submit(invalid)).status, 400);
  assert.equal(
    sql(
      `SELECT count(*) FROM public.responses WHERE survey_version_id = '${version.id}'`,
    ),
    "0",
  );

  const key = randomUUID();
  const original = ["cafe", "gym", "library"];
  const accepted = await submit(original, key);
  assert.equal(accepted.status, 201);
  const replay = await submit(original, key);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), await accepted.json());
  assert.equal((await submit(["gym", "cafe", "library"], key)).status, 409);
  assert.deepEqual(
    JSON.parse(
      sql(
        `SELECT answers FROM public.responses WHERE survey_version_id = '${version.id}'`,
      ),
    ),
    [{ questionId: "ranking", value: original }],
  );

  for (let index = 0; index < 4; index++)
    assert.equal((await submit(["gym", "library", "cafe"])).status, 201);

  const analytics = endpoint + "/analytics";
  const report = async (publication: string) => {
    const reply = await fetch(analytics + "?surveyVersionId=" + publication, {
      headers: author,
    });
    assert.equal(reply.status, 200);
    const body = await reply.json();
    assert.equal(body.surveyVersionId, publication);
    return body;
  };
  const projection = {
    questionId: "ranking",
    title: "Rank the facilities",
    suppressed: false,
    count: 5,
    categories: [],
  };
  assert.deepEqual((await report(version.id)).questions, [projection]);
  assert.equal((await submit(undefined)).status, 201);
  assert.deepEqual((await report(version.id)).questions, [
    {
      questionId: "ranking",
      title: "Rank the facilities",
      suppressed: true,
      categories: [],
    },
  ]);
  for (let index = 0; index < 4; index++)
    assert.equal((await submit([])).status, 201);
  assert.equal(
    sql(
      `SELECT count(*) FROM public.responses WHERE survey_version_id = '${version.id}' AND answers = '[]'::jsonb`,
    ),
    "5",
  );

  const later = await publish();
  const older = await report(version.id);
  assert.equal(older.responseCount, 10);
  assert.deepEqual(older.questions, [projection]);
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
