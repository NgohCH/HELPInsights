import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { surveyFixture } from "../fixtures/survey.ts";

test("the synthetic retention worker respects pinned survey holds, writes durable disposal evidence, and runs while study creation is off", async (t) => {
  const { sql, stack, workspace, retentionPolicy } = surveyFixture();
  const workerRole = "helpinsights_exporter";
  const routine = "public.study_dispose_next_expired()";
  assert.equal(sql(`SELECT to_regprocedure('${routine}') IS NOT NULL`), "t");
  assert.equal(
    sql(`SELECT has_function_privilege('${workerRole}','${routine}','EXECUTE')
    AND NOT has_function_privilege('helpinsights_app','${routine}','EXECUTE')
    AND NOT has_function_privilege('${workerRole}','public.study_dispose_due(uuid,uuid)','EXECUTE')
    AND NOT has_table_privilege('${workerRole}','public.research_studies','DELETE')`),
    "t",
  );
  assert.equal(
    sql(
      "SELECT mode FROM public.creator_tool_settings WHERE tool='research-studies'",
    ),
    "off",
  );
  const [held, first, second, future] = Array.from({ length: 4 }, () =>
    randomUUID(),
  );
  const pinnedSurvey = randomUUID(),
    unheldSurvey = randomUUID(),
    pinnedVersion = randomUUID(),
    unheldVersion = randomUUID(),
    hold = randomUUID(),
    participant = randomUUID();
  sql(`INSERT INTO public.surveys(id,workspace_id,title,privacy_mode,status,retention_policy_id)
    VALUES ('${pinnedSurvey}','${workspace}','Synthetic retained survey','anonymous','published','${retentionPolicy}'),
           ('${unheldSurvey}','${workspace}','Synthetic completed survey','anonymous','published','${retentionPolicy}');
    INSERT INTO public.survey_versions(id,survey_id,version,definition,hash)
      VALUES('${pinnedVersion}','${pinnedSurvey}',1,'{}',repeat('d',64)),('${unheldVersion}','${unheldSurvey}',1,'{}',repeat('e',64));
    INSERT INTO public.research_studies(id,workspace_id,config,created_at,expires_at)
    SELECT id::uuid,'${workspace}','{}',now()-interval '4 days',deadline FROM (VALUES
      ('${held}',now()-interval '3 days'),('${first}',now()-interval '2 days'),
      ('${second}',now()-interval '1 day'),('${future}',now()+interval '1 day')) x(id,deadline);
    INSERT INTO public.research_study_waves VALUES('${held}',1,'${pinnedSurvey}','${pinnedVersion}',repeat('d',64),'{}'),
       ('${first}',1,'${unheldSurvey}','${unheldVersion}',repeat('e',64),'{}'),('${second}',1,'${unheldSurvey}','${unheldVersion}',repeat('e',64),'{}');
    INSERT INTO public.research_study_participants VALUES('${held}',sha256(uuid_send('${participant}')),'${participant}');
    INSERT INTO public.research_study_records VALUES('${held}','${participant}',1,'{"score":3}');
    INSERT INTO public.research_study_links SELECT sha256(uuid_send('${hold}')),'${held}','${participant}',user_id
      FROM public.workspace_memberships WHERE workspace_id='${workspace}' AND role='owner';
    INSERT INTO public.research_study_withdrawals VALUES('${workspace}','${held}',sha256(uuid_send('${hold}')));
    INSERT INTO public.research_study_waves VALUES('${future}',1,'${pinnedSurvey}','${pinnedVersion}',repeat('d',64),'{}');
    INSERT INTO public.research_study_participants(study_id,code_digest)
      SELECT '${future}',sha256(convert_to('synthetic-' || n,'UTF8')) FROM generate_series(1,27) n;
    INSERT INTO public.research_study_withdrawals
      SELECT '${workspace}', study_id,code_digest FROM public.research_study_participants WHERE study_id='${future}' ORDER BY code_digest LIMIT 26;
    INSERT INTO public.retention_holds(id,survey_id,approved_by,reason,evidence_reference,applied_at,expires_at)
      SELECT '${hold}','${pinnedSurvey}',user_id,'research',gen_random_uuid(),now()-interval '1 day',now()+interval '1 day'
      FROM public.workspace_memberships WHERE workspace_id='${workspace}' AND role='owner';`);
  const sweep = () => sql(`SET ROLE ${workerRole}; SELECT ${routine}`);
  const remaining = (study: string) =>
    sql(`SELECT count(*) FROM public.research_studies WHERE id='${study}'`);
  const tombstoneCount = (study: string) =>
    sql(
      `SELECT count(*) FROM public.research_study_disposals WHERE workspace_id='${workspace}' AND study_id='${study}'`,
    );
  assert.equal(sweep(), "1");
  assert.equal(remaining(first), "0");
  assert.equal(remaining(second), "1");
  assert.equal(tombstoneCount(first), "1");
  let container: string | undefined;
  const startWorker = () => {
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
  };
  const stopWorker = () => {
    if (container) {
      stack.docker(["stop", "--time", "3", container]);
      container = undefined;
    }
  };
  t.after(stopWorker);
  startWorker();
  const waitForDisposal = async (id: string) => {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (remaining(id) === "0") break;
      await delay(400);
    }
    assert.equal(remaining(id), "0");
    assert.equal(tombstoneCount(id), "1");
  };
  await waitForDisposal(second);
  const participantCount = () =>
    sql(
      `SELECT count(*) FROM public.research_study_participants WHERE study_id='${future}'`,
    );
  assert.equal(participantCount(), "27");
  assert.equal(remaining(held), "1");
  assert.equal(tombstoneCount(held), "0");
  assert.equal(
    sql(
      `SELECT count(*) FROM public.research_study_records WHERE study_id='${held}'`,
    ),
    "1",
  );
  stopWorker();
  sql(
    `UPDATE public.retention_holds SET applied_at=now()-interval '2 days',expires_at=now()-interval '1 day' WHERE id='${hold}'`,
  );
  assert.equal(
    sql(`SET ROLE ${workerRole}; SELECT public.study_purge_next_withdrawn()`),
    "25",
  );
  assert.equal(participantCount(), "2");
  startWorker();
  await waitForDisposal(held);
  const purgeDeadline = Date.now() + 30000;
  while (Date.now() < purgeDeadline && participantCount() !== "1")
    await delay(400);
  assert.equal(participantCount(), "1");
  assert.equal(
    sql(
      `SELECT count(*) FROM public.research_study_withdrawals WHERE study_id='${future}'`,
    ),
    "26",
  );
  assert.equal(sweep(), "0");
  assert.equal(remaining(future), "1");
  for (const table of [
    "research_study_records",
    "research_study_waves",
    "research_study_participants",
    "research_study_links",
    "research_study_withdrawals",
  ]) {
    assert.equal(
      sql(`SELECT count(*) FROM public.${table} WHERE study_id='${held}'`),
      "0",
    );
  }
  // Simulate the older study row after a restore, then replay the actual independently retained disposal entry.
  sql(`INSERT INTO public.research_studies(id,workspace_id,config,expires_at) VALUES('${held}','${workspace}','{}',now()+interval '1 day');
       SELECT public.study_reconcile_tombstones('${workspace}',jsonb_agg(jsonb_build_object('kind','dispose','workspaceId',workspace_id,'studyId',study_id)))
       FROM public.research_study_disposals WHERE workspace_id='${workspace}' AND study_id='${held}'`);
  assert.equal(remaining(held), "0");
  assert.equal(tombstoneCount(held), "1");
});
