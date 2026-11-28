import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { surveyFixture } from "../fixtures/survey.ts";

test("multiple selections persist once and the report suppresses small positive and negative categories", async () => {
  const { stack, workspace, retentionPolicy, ownerToken, sql } =
    surveyFixture();
  const api = stack.baseUrl() + "/api/v1";
  const author = {
    Authorization: "Bearer " + ownerToken,
    "Content-Type": "application/json",
    Connection: "close",
  };
  const title = "Synthetic facilities";
  const create = await fetch(api + "/surveys", {
    method: "POST",
    headers: author,
    body: JSON.stringify({
      workspaceId: workspace,
      retentionPolicyId: retentionPolicy,
      title,
      privacyMode: "anonymous",
    }),
  });
  assert.equal(create.status, 201);
  const { id } = await create.json();
  const survey = api + "/surveys/" + id;
  const definition = {
    schemaVersion: "1",
    title,
    pages: [
      {
        id: "first",
        questions: [
          {
            id: "facilities",
            code: "facilities",
            title: "Which facilities did you use?",
            type: "multiple_choice",
            required: true,
            options: [
              { code: "wifi", label: "Wi-Fi" },
              { code: "water", label: "Drinking water" },
            ],
          },
        ],
      },
    ],
  };
  const saved = await fetch(survey + "/draft", {
    method: "PUT",
    headers: { ...author, "If-Match": create.headers.get("etag")! },
    body: JSON.stringify(definition),
  });
  assert.equal(saved.status, 200);
  const published = await fetch(survey + "/publish", {
    method: "POST",
    headers: author,
  });
  assert.equal(published.status, 201);
  const version = await published.json();
  const path = api + "/public/s/" + version.publicToken + "/responses";
  const submit = (value: unknown, key = randomUUID()) =>
    fetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": key,
        Connection: "close",
      },
      body: JSON.stringify({
        surveyVersionId: version.id,
        answers: [{ questionId: "facilities", value }],
      }),
    });
  for (const invalid of [[], ["wifi", "wifi"], ["invalid"], "wifi"])
    assert.equal((await submit(invalid)).status, 400);

  const key = randomUUID();
  const first = await submit(["water", "wifi"], key);
  assert.equal(first.status, 201);
  const replay = await submit(["wifi", "water"], key);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), await first.json());
  assert.equal((await submit(["wifi"], key)).status, 409);
  assert.deepEqual(
    JSON.parse(
      sql(
        `SELECT answers FROM public.responses WHERE survey_version_id = '${version.id}'`,
      ),
    ),
    [{ questionId: "facilities", value: ["wifi", "water"] }],
  );
  const report = async () => {
    const response = await fetch(
      survey + "/analytics?surveyVersionId=" + version.id,
      { headers: author },
    );
    assert.equal(response.status, 200);
    return response.json();
  };

  for (let index = 0; index < 5; index++)
    assert.equal((await submit(["wifi"])).status, 201);
  const rareChoice = await report();
  assert.equal(rareChoice.responseCount, 6);
  assert.equal(rareChoice.questions[0].suppressed, true);
  assert.deepEqual(rareChoice.questions[0].categories, []);

  for (let index = 0; index < 4; index++)
    assert.equal((await submit(["wifi", "water"])).status, 201);
  const visible = await report();
  assert.equal(visible.responseCount, 10);
  assert.deepEqual(visible.questions[0], {
    questionId: "facilities",
    title: "Which facilities did you use?",
    suppressed: false,
    count: 10,
    categories: [
      { code: "wifi", label: "Wi-Fi", count: 10 },
      { code: "water", label: "Drinking water", count: 5 },
    ],
  });
});
