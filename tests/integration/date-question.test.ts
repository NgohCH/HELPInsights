import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { strFromU8, unzipSync } from "fflate";
import { surveyFixture } from "../fixtures/survey.ts";

test("saved Date publications store canonical dates and report only version-scoped private counts", async () => {
  const { stack, sql, workspace, retentionPolicy, ownerToken, outsiderToken } =
    surveyFixture();
  const api = stack.baseUrl() + "/api/v1";
  const author = {
    Authorization: "Bearer " + ownerToken,
    "Content-Type": "application/json",
  };
  const title = "Synthetic visit dates";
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
  let revision = created.headers.get("etag")!;
  async function publish(required: boolean) {
    const saved = await fetch(survey + "/draft", {
      method: "PUT",
      headers: { ...author, "If-Match": revision },
      body: JSON.stringify({
        schemaVersion: "1",
        title,
        pages: [
          {
            id: "first",
            questions: [
              {
                id: "visit",
                code: "visit_date",
                title: "Visit date",
                type: "date",
                required,
              },
            ],
          },
        ],
      }),
    });
    assert.equal(saved.status, 200, await saved.text());
    revision = saved.headers.get("etag")!;
    const published = await fetch(survey + "/publish", {
      method: "POST",
      headers: { Authorization: author.Authorization, "If-Match": revision },
    });
    assert.equal(published.status, 201);
    return (await published.json()) as { id: string; publicToken: string };
  }
  const optional = await publish(false);
  const required = await publish(true);
  const submit = (version: typeof optional, value?: unknown) =>
    fetch(api + "/public/s/" + version.publicToken + "/responses", {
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
  const oldDefinition = await fetch(api + "/public/s/" + optional.publicToken);
  assert.equal(oldDefinition.status, 200);
  const publicQuestion = (await oldDefinition.json()).definition.pages[0]
    .questions[0];
  assert.equal(publicQuestion.type, "date");
  assert.equal(publicQuestion.required, false);
  for (const value of [
    "1900-02-29",
    "2024-02-30",
    "2024-02-29T00:00:00Z",
    20240229,
  ]) {
    assert.equal((await submit(optional, value)).status, 400);
  }
  assert.equal((await submit(required)).status, 400);
  assert.equal((await submit(required, "")).status, 400);
  assert.equal((await submit(required, "2024-02-29")).status, 201);

  const dates = [
    "0001-01-01",
    "1600-02-29",
    "2000-02-29",
    "2024-02-29",
    "9999-12-31",
  ];
  for (const value of dates)
    assert.equal((await submit(optional, value)).status, 201);
  assert.equal((await submit(optional)).status, 201);
  const reportUrl = survey + "/analytics?surveyVersionId=" + optional.id;
  const getReport = async () => {
    const response = await fetch(reportUrl, { headers: author });
    assert.equal(response.status, 200);
    const report = await response.json();
    assert.equal(report.surveyVersionId, optional.id);
    return report;
  };
  const privateReport = await getReport();
  assert.equal(privateReport.responseCount, 6);
  assert.deepEqual(privateReport.questions, [
    {
      questionId: "visit",
      title: "Visit date",
      suppressed: true,
      categories: [],
    },
  ]);
  for (let index = 0; index < 4; index++)
    assert.equal((await submit(optional)).status, 201);
  const aggregate = await getReport();
  assert.equal(aggregate.responseCount, 10);
  assert.deepEqual(aggregate.questions, [
    {
      questionId: "visit",
      title: "Visit date",
      suppressed: false,
      categories: [],
      count: 5,
    },
  ]);
  for (const value of dates)
    assert.equal(JSON.stringify(aggregate).includes(value), false);

  const sqlRows = (version: string) =>
    JSON.parse(
      sql(
        "SELECT jsonb_agg(answers ORDER BY answers->0->>'value' NULLS FIRST) " +
          "FROM public.responses WHERE survey_version_id = '" +
          version +
          "'",
      ),
    );
  assert.deepEqual(sqlRows(optional.id), [
    [],
    [],
    [],
    [],
    [],
    ...dates.map((value) => [{ questionId: "visit", value }]),
  ]);
  assert.deepEqual(sqlRows(required.id), [
    [{ questionId: "visit", value: "2024-02-29" }],
  ]);
  const foreignReport = await fetch(reportUrl, {
    headers: { Authorization: "Bearer " + outsiderToken },
  });
  assert.equal(foreignReport.status, 404);

  const queued = await fetch(survey + "/exports", {
    method: "POST",
    headers: author,
    body: JSON.stringify({
      format: "jasp_csv_bundle",
      surveyVersionId: optional.id,
    }),
  });
  assert.equal(queued.status, 202);
  const { id: jobId } = await queued.json();
  const jobUrl = api + "/exports/" + jobId;
  let job: { status: string; downloadUrl?: string };
  for (let attempt = 0; attempt < 40; attempt++) {
    const status = await fetch(jobUrl, { headers: author });
    assert.equal(status.status, 200);
    job = await status.json();
    assert.notEqual(job.status, "failed");
    if (job.status === "completed") break;
    await delay(150);
  }
  assert.equal(job!.status, "completed");
  assert.ok(job!.downloadUrl);
  const destination = new URL(job!.downloadUrl, api);
  assert.equal(
    (
      await fetch(destination, {
        headers: { Authorization: "Bearer " + outsiderToken },
      })
    ).status,
    404,
  );
  const exportResponse = await fetch(destination, { headers: author });
  assert.equal(exportResponse.status, 200);
  const archive = unzipSync(new Uint8Array(await exportResponse.arrayBuffer()));
  const [header, ...rows] = strFromU8(archive["responses.csv"])
    .slice(0, -2)
    .split("\r\n");
  assert.equal(header, "visit_date");
  assert.deepEqual(rows.sort(), ["", "", "", "", "", ...dates].sort());
  assert.equal(
    JSON.parse(strFromU8(archive["manifest.json"])).surveyVersionId,
    optional.id,
  );
  assert.match(
    strFromU8(archive["codebook.csv"]),
    new RegExp("text,,,blank," + optional.id + ","),
  );
});
