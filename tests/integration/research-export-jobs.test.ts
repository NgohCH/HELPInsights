import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { unzipSync, strFromU8 } from "fflate";
import { surveyFixture } from "../fixtures/survey.ts";
import { universityResearchAuthor } from "../fixtures/research-consent.ts";

test("a real worker builds an encrypted expiring study export and download rechecks ownership, grants, withdrawal and study expiry", async (t) => {
  const fixture = surveyFixture(),
    { sql, workspace, retentionPolicy, stack } = fixture;
  const headers = universityResearchAuthor(fixture);
  const second = surveyFixture(),
    other = universityResearchAuthor(second);
  const origin = stack.baseUrl(),
    catalogue =
      origin + "/api/v1/workspaces/" + workspace + "/research-studies";
  const api = (
    url: string,
    method = "GET",
    body?: unknown,
    identity = headers,
  ) =>
    fetch(url, {
      method,
      headers: identity,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const before = sql(
    "SELECT mode FROM public.creator_tool_settings WHERE tool='research-studies'",
  );
  t.after(() =>
    sql(
      "UPDATE public.creator_tool_settings SET mode='" +
        before +
        "' WHERE tool='research-studies'",
    ),
  );
  const survey = randomUUID(),
    version = randomUUID();
  const definition = {
    schemaVersion: "1",
    title: "Synthetic hours",
    pages: [
      {
        id: "page",
        questions: [
          {
            id: "q",
            code: "hours",
            title: "Hours",
            type: "number",
            required: false,
          },
        ],
      },
    ],
  };
  sql(`UPDATE public.creator_tool_settings SET mode='university' WHERE tool='research-studies';
      INSERT INTO public.workspace_memberships(workspace_id,user_id,role) SELECT '${workspace}', user_id,'editor' FROM public.workspace_memberships WHERE workspace_id='${second.workspace}' AND role='owner';
      INSERT INTO public.surveys(id,workspace_id,title,privacy_mode,status,retention_policy_id)
        VALUES('${survey}','${workspace}','Synthetic hours','anonymous','published','${retentionPolicy}');
      INSERT INTO public.survey_versions(id,survey_id,version,definition,hash) VALUES('${version}','${survey}',1,'${JSON.stringify(definition)}',repeat('e',64));
      INSERT INTO public.distributions(token_hash,survey_version_id,eligibility_mode) VALUES(sha256(uuid_send('${version}')),'${version}','open')`);
  const create = await api(catalogue, "POST", {
    title: "Synthetic export",
    clearanceReference: "SYN-CLEAR",
    retentionPolicyId: retentionPolicy,
    retentionDays: 7,
    assignmentSeed: "Synthetic seed",
    arms: ["A", "B"],
    waves: [{ wave: 1, label: "Baseline", surveyVersionId: version }],
    items: [
      { code: "hours", label: "Hours", min: 0, max: 24, measure: "scale" },
    ],
    scales: [],
  });
  assert.equal(create.status, 201);
  const { id: study } = await create.json();
  const source = catalogue + "/" + study,
    jobs = source + "/export-jobs";
  const oldEndpoint = await api(source + "/export");
  assert.equal(oldEndpoint.status, 404);
  assert.notEqual(oldEndpoint.headers.get("content-type"), "application/zip");
  const code = randomBytes(32).toString("base64url");
  assert.equal(
    (
      await api(source + "/records", "POST", {
        participantCode: code,
        wave: 1,
        answers: { hours: 3.5 },
      })
    ).status,
    201,
  );
  type State = {
    id: string;
    status: string;
    expiresAt: string;
    downloadUrl: string | null;
  };
  async function ready() {
    const queued = await api(jobs, "POST");
    assert.equal(queued.status, 202);
    let job: State = await queued.json();
    assert.equal(job.status, "queued");
    const deadline = Date.now() + 30000;
    while (job.status === "queued" && Date.now() < deadline) {
      await delay(200);
      const status = await api(jobs + "/" + job.id);
      assert.equal(status.status, 200);
      assert.equal(status.headers.get("cache-control"), "no-store");
      job = await status.json();
    }
    assert.equal(job.status, "completed");
    assert.ok(job.downloadUrl);
    assert.ok(Date.parse(job.expiresAt) <= Date.now() + 15 * 60000);
    return { ...job, url: origin + job.downloadUrl };
  }
  const job = await ready(),
    audit = () =>
      sql(
        `SELECT count(*) FROM public.research_study_export_audit WHERE study_id='${study}'`,
      );
  assert.equal(audit(), "0");
  assert.equal((await api(job.url, "GET", undefined, other)).status, 404);
  assert.equal((await fetch(job.url)).status, 401);
  assert.equal(
    (await api(job.url.replace(/.$/, job.url.endsWith("A") ? "B" : "A")))
      .status,
    404,
  );
  sql(
    "UPDATE public.creator_tool_settings SET mode='off' WHERE tool='research-studies'",
  );
  assert.equal((await api(job.url)).status, 403);
  sql(
    "UPDATE public.creator_tool_settings SET mode='university' WHERE tool='research-studies'",
  );
  const download = await api(job.url);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("cache-control"), "no-store");
  const bytes = Buffer.from(await download.arrayBuffer());
  assert.equal(
    strFromU8(unzipSync(bytes)["research.csv"]).trim().split("\n").length,
    2,
  );
  const stored = Buffer.from(
    sql(
      `SELECT encode(sealed,'hex') FROM public.research_export_jobs WHERE id='${job.id}'`,
    ),
    "hex",
  );
  assert.equal(stored.length, bytes.length + 28);
  assert.ok(!stored.includes(bytes));
  assert.equal(audit(), "1");
  assert.equal(
    (await api(source + "/withdrawals", "POST", { participantCode: code }))
      .status,
    200,
  );
  assert.equal((await api(job.url)).status, 410);
  assert.equal(
    (await (await api(jobs + "/" + job.id)).json()).status,
    "invalidated",
  );
  const next = await ready();
  const clean = await api(next.url);
  assert.equal(
    strFromU8(
      unzipSync(new Uint8Array(await clean.arrayBuffer()))["research.csv"],
    )
      .trim()
      .split("\n").length,
    1,
  );
  sql(
    `UPDATE public.research_export_jobs SET expires_at=now()-interval '1 minute' WHERE id='${next.id}'`,
  );
  assert.equal(
    (await (await api(jobs + "/" + next.id)).json()).status,
    "expired",
  );
  const timeout = Date.now() + 15000;
  while (
    Date.now() < timeout &&
    sql(
      `SELECT count(sealed) FROM public.research_export_jobs WHERE id IN ('${job.id}','${next.id}')`,
    ) !== "0"
  )
    await delay(200);
  assert.equal(
    sql(
      `SELECT count(sealed) FROM public.research_export_jobs WHERE id IN ('${job.id}','${next.id}')`,
    ),
    "0",
  );
  const restored = await ready();
  sql(`SELECT public.study_reconcile_tombstones('${workspace}','[]')`);
  assert.equal((await api(restored.url)).status, 410);
  const expiring = await ready();
  sql(
    `UPDATE public.research_studies SET created_at=now()-interval '2 days',expires_at=now()-interval '1 day' WHERE id='${study}'`,
  );
  assert.equal((await api(expiring.url)).status, 410);
  assert.equal((await api(jobs, "POST")).status, 410);
});
