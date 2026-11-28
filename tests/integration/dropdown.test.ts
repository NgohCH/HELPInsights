import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { strFromU8, unzipSync } from "fflate";
import { surveyFixture } from "../fixtures/survey.ts";

test("Dropdown publications keep labels, exact answers and privacy-filtered aggregates for each version", async () => {
  const { stack, sql, workspace, retentionPolicy, ownerToken, outsiderToken } =
    surveyFixture();
  const api = stack.baseUrl() + "/api/v1";
  const author = {
    Authorization: "Bearer " + ownerToken,
    "Content-Type": "application/json",
  };
  const foreign = { Authorization: "Bearer " + outsiderToken };
  const title = "Synthetic Dropdown preferences";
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
  let etag = create.headers.get("etag")!;
  async function publish(label: string, required: boolean) {
    const saved = await fetch(survey + "/draft", {
      method: "PUT",
      headers: { ...author, "If-Match": etag },
      body: JSON.stringify({
        schemaVersion: "1",
        title,
        pages: [
          {
            id: "first",
            questions: [
              {
                id: "location",
                code: "preferred_location",
                type: "dropdown",
                title: "Preferred location",
                required,
                options: [
                  { code: "library", label },
                  { code: "garden", label: "Garden" },
                ],
              },
            ],
          },
        ],
      }),
    });
    assert.equal(saved.status, 200, await saved.text());
    etag = saved.headers.get("etag")!;
    const published = await fetch(survey + "/publish", {
      method: "POST",
      headers: { Authorization: author.Authorization, "If-Match": etag },
    });
    assert.equal(published.status, 201);
    return (await published.json()) as { id: string; publicToken: string };
  }
  const initial = await publish("Library", false);
  const latest = await publish("Quiet library", true);
  const link = (version: typeof initial) =>
    api + "/public/s/" + version.publicToken;
  async function checkQuestion(
    version: typeof initial,
    label: string,
    required: boolean,
  ) {
    const response = await fetch(link(version));
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).definition.pages[0].questions[0], {
      id: "location",
      code: "preferred_location",
      title: "Preferred location",
      type: "dropdown",
      required,
      options: [
        { code: "library", label },
        { code: "garden", label: "Garden" },
      ],
    });
  }
  await checkQuestion(initial, "Library", false);
  await checkQuestion(latest, "Quiet library", true);
  const live = await fetch(api + "/live-sessions", {
    method: "POST",
    headers: author,
    body: JSON.stringify({ quizVersionId: latest.id, mode: "live_poll" }),
  });
  assert.equal(
    live.status,
    400,
    "Dropdown publication stays outside Live Poll",
  );
  const submit = (version: typeof initial, value?: unknown) =>
    fetch(link(version) + "/responses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({
        surveyVersionId: version.id,
        answers: value === undefined ? [] : [{ questionId: "location", value }],
      }),
    });
  for (const invalid of ["Library", "unused", 1, ["library", "garden"]]) {
    assert.equal((await submit(initial, invalid)).status, 400);
  }
  assert.equal((await submit(latest)).status, 400);
  assert.equal((await submit(latest, "garden")).status, 201);
  for (const value of [
    "library",
    "library",
    "library",
    "library",
    "library",
    "garden",
  ]) {
    assert.equal((await submit(initial, value)).status, 201);
  }
  const report = (version: string) =>
    survey + "/analytics?surveyVersionId=" + version;
  async function getReport(expectedCount: number) {
    const response = await fetch(report(initial.id), { headers: author });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.surveyVersionId, initial.id);
    assert.equal(body.responseCount, expectedCount);
    return body.questions;
  }
  const suppressed = [
    {
      questionId: "location",
      title: "Preferred location",
      suppressed: true,
      categories: [],
    },
  ];
  assert.deepEqual(await getReport(6), suppressed);
  for (const value of ["garden", "garden", "garden", "garden", undefined]) {
    assert.equal((await submit(initial, value)).status, 201);
  }
  assert.deepEqual(await getReport(11), suppressed);
  for (let blanks = 0; blanks < 4; blanks++)
    assert.equal((await submit(initial)).status, 201);
  assert.deepEqual(await getReport(15), [
    {
      questionId: "location",
      title: "Preferred location",
      suppressed: false,
      count: 10,
      categories: [
        { code: "library", label: "Library", count: 5 },
        { code: "garden", label: "Garden", count: 5 },
      ],
    },
  ]);
  const otherReport = await fetch(report(latest.id), { headers: author });
  assert.equal(otherReport.status, 200);
  assert.equal((await otherReport.json()).responseCount, 1);
  assert.equal(
    (await fetch(report(initial.id), { headers: foreign })).status,
    404,
  );
  assert.equal(
    sql(`
    SELECT coalesce(answers->0->>'value', 'blank'), count(*)
    FROM public.responses WHERE survey_version_id = '${initial.id}'
    GROUP BY 1 ORDER BY 1
  `),
    "blank|5\ngarden|5\nlibrary|5",
  );

  const queued = await fetch(survey + "/exports", {
    method: "POST",
    headers: author,
    body: JSON.stringify({
      format: "jasp_csv_bundle",
      surveyVersionId: initial.id,
    }),
  });
  assert.equal(queued.status, 202);
  const { id: jobId } = await queued.json();
  let result: { status: string; downloadUrl?: string } = { status: "queued" };
  for (
    let attempt = 0;
    attempt < 40 && result.status !== "completed";
    attempt++
  ) {
    await delay(150);
    const status = await fetch(api + "/exports/" + jobId, { headers: author });
    assert.equal(status.status, 200);
    result = await status.json();
    assert.notEqual(result.status, "failed");
  }
  assert.equal(result.status, "completed");
  assert.ok(result.downloadUrl);
  const archive = await fetch(new URL(result.downloadUrl, api), {
    headers: author,
  });
  assert.equal(archive.status, 200);
  const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
  const [header, ...rows] = strFromU8(files["responses.csv"])
    .slice(0, -2)
    .split("\r\n");
  assert.equal(header, "preferred_location");
  assert.deepEqual(rows.sort(), [
    ...Array(5).fill(""),
    ...Array(5).fill("garden"),
    ...Array(5).fill("library"),
  ]);
  assert.equal(
    JSON.parse(strFromU8(files["manifest.json"])).surveyVersionId,
    initial.id,
  );
  const codebook = strFromU8(files["codebook.csv"]);
  assert.match(
    codebook,
    new RegExp("nominal,library,Library,blank," + initial.id + ","),
  );
  assert.doesNotMatch(codebook, /Quiet library/);
});
