import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { surveyFixture } from "../fixtures/survey.ts";

test("rating responses preserve numeric values and version-scoped small-cell reporting", async () => {
  const { stack, sql, workspace, retentionPolicy, ownerToken, outsiderToken } =
    surveyFixture();
  const api = stack.baseUrl() + "/api/v1";
  const author = {
    Authorization: "Bearer " + ownerToken,
    "Content-Type": "application/json",
  };
  const title = "Synthetic optional visit rating";
  const create = await fetch(api + "/surveys", {
    method: "POST",
    headers: author,
    body: JSON.stringify({
      workspaceId: workspace,
      title,
      privacyMode: "anonymous",
      retentionPolicyId: retentionPolicy,
    }),
  });
  assert.equal(create.status, 201);
  const { id } = await create.json();
  const survey = api + "/surveys/" + id;
  const saved = await fetch(survey + "/draft", {
    method: "PUT",
    headers: { ...author, "If-Match": create.headers.get("etag")! },
    body: JSON.stringify({
      schemaVersion: "1",
      title,
      pages: [
        {
          id: "first",
          questions: [
            {
              id: "visit",
              code: "visit",
              type: "rating",
              title: "Rate your visit",
              required: false,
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
    return response.json();
  }
  const version = await publish();
  const route = api + "/public/s/" + version.publicToken + "/responses";
  const submit = (value?: unknown) =>
    fetch(route, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({
        surveyVersionId: version.id,
        answers: value === undefined ? [] : [{ questionId: "visit", value }],
      }),
    });
  for (const invalid of [0, 6, 3.5, "3"])
    assert.equal((await submit(invalid)).status, 400);
  for (const value of [1, 1, 1, 1, 1, 5])
    assert.equal((await submit(value)).status, 201);

  const analytics = survey + "/analytics";
  const getReport = async (id: string) => {
    const response = await fetch(analytics + "?surveyVersionId=" + id, {
      headers: author,
    });
    assert.equal(response.status, 200);
    const report = await response.json();
    assert.equal(report.surveyVersionId, id);
    return report;
  };
  const hidden = {
    questionId: "visit",
    title: "Rate your visit",
    suppressed: true,
    categories: [],
  };
  const smallCategory = await getReport(version.id);
  assert.equal(smallCategory.responseCount, 6);
  assert.deepEqual(smallCategory.questions, [hidden]);
  for (const value of [5, 5, 5, 5, undefined])
    assert.equal((await submit(value)).status, 201);
  const smallUnanswered = await getReport(version.id);
  assert.equal(smallUnanswered.responseCount, 11);
  assert.deepEqual(smallUnanswered.questions, [hidden]);
  for (let index = 0; index < 4; index++)
    assert.equal((await submit()).status, 201);

  const later = await publish();
  const distribution = await getReport(version.id);
  assert.equal(distribution.responseCount, 15);
  assert.deepEqual(distribution.questions, [
    {
      questionId: "visit",
      title: "Rate your visit",
      suppressed: false,
      count: 10,
      categories: [1, 2, 3, 4, 5].map((value) => ({
        code: String(value),
        label: String(value),
        count: value === 1 || value === 5 ? 5 : 0,
      })),
    },
  ]);
  assert.equal((await getReport(later.id)).responseCount, 0);
  assert.equal(
    sql(
      `SELECT count(*) FROM public.responses WHERE survey_version_id = '${version.id}' AND jsonb_typeof(answers->0->'value') = 'number'`,
    ),
    "10",
  );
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
