import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { surveyFixture } from "../fixtures/survey.ts";

test("the published Long text API rejects invalid values and persists one multiline answer", async () => {
  const { stack, sql, workspace, ownerToken, retentionPolicy } =
    surveyFixture();
  const api = stack.baseUrl() + "/api/v1";
  const author = {
    Authorization: "Bearer " + ownerToken,
    "Content-Type": "application/json",
    Connection: "close",
  };
  const title = "Synthetic Long text feedback";
  const creation = await fetch(api + "/surveys", {
    method: "POST",
    headers: author,
    body: JSON.stringify({
      workspaceId: workspace,
      title,
      privacyMode: "anonymous",
      retentionPolicyId: retentionPolicy,
    }),
  });
  assert.equal(creation.status, 201);
  const { id } = await creation.json();
  const survey = api + "/surveys/" + id;
  const saved = await fetch(survey + "/draft", {
    method: "PUT",
    headers: { ...author, "If-Match": creation.headers.get("etag")! },
    body: JSON.stringify({
      schemaVersion: "1",
      title,
      pages: [
        {
          id: "first",
          questions: [
            {
              id: "notes",
              code: "notes",
              type: "long_text",
              title: "Your feedback",
              required: true,
            },
          ],
        },
      ],
    }),
  });
  assert.equal(saved.status, 200);
  const published = await fetch(survey + "/publish", {
    method: "POST",
    headers: author,
  });
  assert.equal(published.status, 201);
  const version = await published.json();
  const endpoint = api + "/public/s/" + version.publicToken + "/responses";
  const submit = (value: unknown, key = randomUUID()) =>
    fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": key,
        Connection: "close",
      },
      body: JSON.stringify({
        surveyVersionId: version.id,
        answers: [{ questionId: "notes", value }],
      }),
    });
  for (const input of [" ", "x".repeat(5_001), 42, null])
    assert.equal((await submit(input)).status, 400);
  const value =
    "Room was accessible.\n" + "Synthetic note. ".repeat(40).trimEnd();
  const key = randomUUID();
  const accepted = await submit(value, key);
  assert.equal(accepted.status, 201);
  const replay = await submit(value, key);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), await accepted.json());
  assert.deepEqual(
    JSON.parse(
      sql(
        `SELECT answers FROM public.responses WHERE survey_version_id = '${version.id}'`,
      ),
    ),
    [{ questionId: "notes", value }],
  );
});
