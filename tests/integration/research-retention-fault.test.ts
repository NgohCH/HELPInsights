import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { surveyFixture } from "../fixtures/survey.ts";

test("a disposal failure degrades worker readiness while the separate withdrawal purge proceeds, then recovery restores readiness", async (t) => {
  const { workspace, sql, stack } = surveyFixture();
  const expired = randomUUID(),
    future = randomUUID(),
    participant = randomUUID();
  // Only this fixture's study is referenced, so its disposal rolls back at the foreign key.
  sql(`INSERT INTO public.research_studies(id,workspace_id,config,created_at,expires_at) VALUES
        ('${expired}','${workspace}','{}',now()-interval '2 days',now()-interval '1 day'),
        ('${future}','${workspace}','{}',now(),now()+interval '1 day');
      CREATE TABLE public.synthetic_study_disposal_dependency(study_id uuid PRIMARY KEY REFERENCES public.research_studies(id));
      INSERT INTO public.synthetic_study_disposal_dependency VALUES('${expired}');
      INSERT INTO public.research_study_participants VALUES ('${future}',sha256(uuid_send('${participant}')),'${participant}');
      INSERT INTO public.research_study_withdrawals VALUES ('${workspace}','${future}',sha256(uuid_send('${participant}')));`);
  let container: string | undefined;
  t.after(() => {
    if (container) stack.docker(["stop", "--time", "3", container]);
    sql("DROP TABLE IF EXISTS public.synthetic_study_disposal_dependency");
    sql(
      `DELETE FROM public.research_studies WHERE workspace_id='${workspace}' AND id IN ('${expired}','${future}')`,
    );
  });
  container = stack
    .compose(
      "run",
      "--rm",
      "--detach",
      "--no-deps",
      "-e",
      "NODE_ENV=test",
      "-e",
      "HELPINSIGHTS_DEV_RESEARCH_RETENTION=synthetic",
      "worker",
    )
    .trim();
  assert.match(container, /^[0-9a-f]{64}$/);
  const id = container;
  async function waitFor(read: () => string, expected: string) {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (read() === expected) return;
      await delay(400);
    }
    assert.equal(read(), expected);
  }
  const rows = () =>
    sql(`SELECT (SELECT count(*) FROM public.research_studies WHERE id='${expired}') || ':' ||
    (SELECT count(*) FROM public.research_study_participants WHERE study_id='${future}') || ':' ||
    (SELECT count(*) FROM public.research_study_disposals WHERE study_id='${expired}')`);
  const ready = () =>
    stack
      .docker([
        "exec",
        id,
        "node",
        "-e",
        "console.log(require('node:fs').existsSync('/tmp/helpinsights-export-worker.ready'))",
      ])
      .trim();
  function logs() {
    const result = spawnSync(
      "docker",
      ["--context", process.env.HELPINSIGHTS_TEST_CONTEXT!, "logs", id],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0);
    return result.stdout + result.stderr;
  }
  await waitFor(rows, "1:0:0");
  // In a cumulative run an earlier expired study may have used the initial
  // disposal slot while this study's unrelated withdrawal was already purged.
  await waitFor(
    () => String(logs().includes("Study retention disposal failed")),
    "true",
  );
  await waitFor(ready, "false");
  assert.match(logs(), /Study retention disposal failed/);
  assert.ok(!logs().includes(expired));
  assert.ok(!logs().includes("synthetic_study_disposal_dependency"));
  // Introduce a fresh withdrawal after confirmed degradation. This proves the
  // purge keeps working during the failure, even if the first purge preceded it.
  const laterParticipant = randomUUID();
  sql(`INSERT INTO public.research_study_participants VALUES
        ('${future}',sha256(uuid_send('${laterParticipant}')),'${laterParticipant}');
      INSERT INTO public.research_study_withdrawals VALUES
        ('${workspace}','${future}',sha256(uuid_send('${laterParticipant}')));`);
  await waitFor(rows, "1:0:0");
  assert.equal(ready(), "false");
  sql("DROP TABLE public.synthetic_study_disposal_dependency");
  await waitFor(rows, "0:0:1");
  await waitFor(ready, "true");
  assert.match(logs(), /Study retention disposal recovered/);
});
