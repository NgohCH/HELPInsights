import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { universityResearchAuthor } from "../fixtures/research-consent.ts";
import { surveyFixture } from "../fixtures/survey.ts";

test("research studies pin published versions and isolate longitudinal records, withdrawals, holds and expiry", async (t) => {
  const fixture = surveyFixture();
  const { sql, workspace, retentionPolicy } = fixture;
  const session = universityResearchAuthor(fixture).Cookie.split("=")[1]!;
  const proof = (token: string) =>
    "decode('" + createHash("sha256").update(token).digest("hex") + "','hex')";
  const arg = (s: string) => "'" + s.replaceAll("'", "''") + "'";
  const json = (value: unknown) => arg(JSON.stringify(value)) + "::jsonb";
  const call = (
    name: string,
    args: string[],
    token = session,
    target = workspace,
  ) => {
    const value = sql(
      "SET ROLE helpinsights_app; SELECT public.study_" +
        name +
        "(" +
        [proof(token), arg(target), ...args].join(",") +
        ")",
    );
    return JSON.parse(value);
  };
  const survey = randomUUID();
  const versions = [randomUUID(), randomUUID()];
  const definition = {
    schemaVersion: "1",
    title: "Synthetic numbers",
    pages: [
      {
        id: "page",
        questions: [
          {
            id: "score",
            code: "score",
            title: "Practice score",
            type: "rating",
            required: false,
          },
        ],
      },
    ],
  };
  sql(
    `INSERT INTO public.surveys(id,workspace_id,title,privacy_mode,status,retention_policy_id) VALUES ('${survey}','${workspace}','Synthetic numbers','anonymous','published','${retentionPolicy}');`,
  );
  for (const [i, id] of versions.entries())
    sql(
      `INSERT INTO public.survey_versions(id,survey_id,version,definition,hash) VALUES ('${id}','${survey}',${i + 1},${json(definition)},repeat('d',64));`,
    );
  for (const v of versions)
    sql(
      `INSERT INTO public.distributions(token_hash,survey_version_id,eligibility_mode) VALUES(sha256(uuid_send('${v}')), '${v}', 'open')`,
    );
  const config = {
    title: "Synthetic practice",
    clearanceReference: "SYN-BOARD-44",
    consentVersionReference: "SYN-CONSENT-2",
    instrumentRightsReference: "SYN-LICENSE-1",
    retentionPolicyId: retentionPolicy,
    retentionDays: 7,
    assignmentSeed: "synthetic-assignment",
    arms: ["A", "B"],
    items: [{ code: "score", label: "Practice score", min: 1, max: 5 }],
    scales: [],
    waves: versions.map((surveyVersionId, i) => ({
      wave: i + 1,
      label: "Wave " + (i + 1),
      surveyVersionId,
    })),
  };
  const create = (value: unknown) => call("create", [json(value)]);
  assert.equal(call("list", []).outcome, "forbidden");
  const previous = sql(
    "SELECT mode FROM public.creator_tool_settings WHERE tool='research-studies'",
  );
  assert.equal(previous, "off");
  t.after(() =>
    sql(
      "UPDATE public.creator_tool_settings SET mode=" +
        arg(previous) +
        " WHERE tool='research-studies'",
    ),
  );
  sql(
    "UPDATE public.creator_tool_settings SET mode='university' WHERE tool='research-studies'",
  );
  assert.equal(call("list", [], fixture.ownerToken).outcome, "forbidden");
  assert.equal(call("list", [], session, fixture.outside).outcome, "forbidden");
  assert.equal(create({ ...config, retentionDays: 91 }).outcome, "invalid");
  const { retentionDays, ...withoutPeriod } = config;
  assert.equal(create(withoutPeriod).outcome, "invalid");
  assert.equal(
    create({ ...config, consentVersionReference: " " }).outcome,
    "invalid",
  );
  assert.equal(
    create({ ...config, instrumentRightsReference: "x".repeat(121) }).outcome,
    "invalid",
  );
  assert.equal(
    create({
      ...config,
      items: [{ code: "unknown", min: 1, max: 5, label: "Missing" }],
    }).outcome,
    "invalid",
  );
  const pin = arg(versions[0]!);
  assert.deepEqual(call("instrument", [pin]).data.items, [
    { code: "score", label: "Practice score", type: "rating" },
  ]);
  sql(
    "UPDATE public.distributions SET eligibility_mode='invitation' WHERE survey_version_id=" +
      pin,
  );
  assert.equal(call("instrument", [pin]).outcome, "missing");
  assert.equal(create(config).outcome, "invalid");
  sql(
    "UPDATE public.distributions SET eligibility_mode='open' WHERE survey_version_id=" +
      pin,
  );
  sql(
    "INSERT INTO public.publication_response_caps(survey_version_id,response_limit) VALUES(" +
      pin +
      ",12)",
  );
  assert.equal(create(config).outcome, "invalid");
  sql(
    "DELETE FROM public.publication_response_caps WHERE survey_version_id=" +
      pin,
  );
  const hiddenVersion = randomUUID(),
    hidden = structuredClone(definition);
  Object.assign(hidden.pages[0]!.questions[0]!, {
    visibleWhen: { questionId: "controller", optionCode: "yes" },
  });
  sql(`INSERT INTO public.survey_versions(id,survey_id,version,definition,hash) VALUES ('${hiddenVersion}','${survey}',3,${json(hidden)},repeat('d',64));
    INSERT INTO public.distributions(token_hash,survey_version_id,eligibility_mode) VALUES(sha256(uuid_send('${hiddenVersion}')),'${hiddenVersion}','open')`);
  assert.deepEqual(call("instrument", [arg(hiddenVersion)]).data.items, []);
  assert.equal(
    create({
      ...config,
      waves: [{ wave: 1, label: "Hidden", surveyVersionId: hiddenVersion }],
    }).outcome,
    "invalid",
  );
  sql(
    `UPDATE public.retention_policies SET notice_days=8 WHERE id='${retentionPolicy}'`,
  );
  const study = create(config);
  assert.equal(study.outcome, "ok");
  const id = arg(study.data.id);
  const studyNoticeDue = () =>
    call("list", []).data.items.find(
      (row: { id: string }) => row.id === study.data.id,
    )?.noticeDue;
  assert.equal(studyNoticeDue(), true);
  sql(
    `UPDATE public.retention_policies SET notice_days=NULL WHERE id='${retentionPolicy}'`,
  );
  assert.equal(studyNoticeDue(), true);
  sql(
    `UPDATE public.research_studies SET expires_at=created_at+interval '9 days' WHERE id=${id}`,
  );
  assert.equal(studyNoticeDue(), false);
  sql(
    `UPDATE public.research_studies SET expires_at=created_at+interval '7 days' WHERE id=${id}`,
  );
  assert.equal(studyNoticeDue(), true);
  assert.equal(
    study.data.consentVersionReference,
    config.consentVersionReference,
  );
  assert.equal(
    study.data.instrumentRightsReference,
    config.instrumentRightsReference,
  );
  assert.deepEqual(study.data.waveVersionHashes, {
    "1": "d".repeat(64),
    "2": "d".repeat(64),
  });

  assert.equal(
    call("read", [id]).data.clearanceReference,
    config.clearanceReference,
  );
  assert.equal(call("list", []).data.items[0].id, study.data.id);
  const code = randomBytes(32).toString("base64url");
  const record = (studyId: string, wave: number, answers: unknown) =>
    call("record", [studyId, String(wave), arg(code), json(answers)]);
  const allocation = call("enroll", [id, arg(code)]);
  assert.equal(allocation.outcome, "accepted");
  assert.deepEqual(call("enroll", [id, arg(code)]), {
    outcome: "retry",
    data: allocation.data,
  });
  assert.equal(record(id, 1, { score: 8 }).outcome, "invalid");
  assert.equal(record(id, 1, { imaginary: 2 }).outcome, "invalid");
  assert.equal(record(id, 1, { score: 3 }).outcome, "accepted");
  assert.equal(record(id, 1, { score: 3 }).outcome, "retry");
  assert.equal(record(id, 1, { score: 4 }).outcome, "conflict");
  assert.equal(record(id, 2, { score: null }).outcome, "accepted");
  const token = randomBytes(32),
    replacement = randomBytes(32);
  const digest = (b: Buffer) =>
    "decode('" + createHash("sha256").update(b).digest("hex") + "','hex')";
  const participant = (op: string, args: string[]) =>
    JSON.parse(
      sql(
        "SET ROLE helpinsights_app; SELECT public.study_participant_" +
          op +
          "(" +
          args.join(",") +
          ")",
      ),
    );
  assert.equal(
    call("issue_link", [id, arg(code), digest(token)]).outcome,
    "ok",
  );
  assert.equal(
    participant("read", [digest(token)]).data.waves[0].completed,
    true,
  );
  assert.equal(
    call("issue_link", [id, arg(code), digest(replacement)]).outcome,
    "ok",
  );
  assert.equal(participant("read", [digest(token)]).outcome, "missing");
  assert.equal(
    participant("record", [digest(replacement), "2", json({ score: null })])
      .outcome,
    "retry",
  );
  assert.equal(
    participant("record", [digest(replacement), "1", json({ score: 5 })])
      .outcome,
    "conflict",
  );
  assert.ok(
    !JSON.stringify(participant("read", [digest(replacement)])).includes(
      "SYN-",
    ),
  );
  const nextCode = randomUUID(),
    nextToken = digest(randomBytes(32));
  assert.equal(
    call("issue_link", [id, arg(nextCode), nextToken]).outcome,
    "ok",
  );
  assert.equal(
    participant("record", [nextToken, "1", json({ score: 3 })]).outcome,
    "accepted",
  );
  assert.deepEqual(
    participant("record", [nextToken, "1", json({ score: 3 })]),
    { outcome: "retry", data: { wave: 1 } },
  );
  assert.equal(
    participant("record", [nextToken, "2", json({ score: 88 })]).outcome,
    "invalid",
  );
  sql(
    "UPDATE public.creator_tool_settings SET mode='off' WHERE tool='research-studies'",
  );
  assert.equal(participant("read", [nextToken]).outcome, "missing");
  sql(
    "UPDATE public.creator_tool_settings SET mode='university' WHERE tool='research-studies'",
  );
  const researcher = sql(
    "SELECT user_id FROM public.workspace_memberships WHERE workspace_id=" +
      arg(workspace) +
      " AND role='owner'",
  );
  sql(
    "UPDATE public.creator_tool_settings SET mode='approved' WHERE tool='research-studies'",
  );
  assert.equal(participant("read", [nextToken]).outcome, "missing");
  sql(
    `INSERT INTO public.creator_tool_grants(tool,workspace_id,subject_type,subject_id) VALUES('research-studies',${arg(workspace)},'user',${arg(researcher)})`,
  );
  assert.equal(participant("read", [nextToken]).outcome, "ok");
  sql(
    `DELETE FROM public.creator_tool_grants WHERE tool='research-studies' AND workspace_id=${arg(workspace)}`,
  );
  assert.equal(
    participant("record", [nextToken, "2", json({ score: 3 })]).outcome,
    "missing",
  );
  sql(
    "UPDATE public.creator_tool_settings SET mode='university' WHERE tool='research-studies'",
  );
  assert.equal(call("withdraw", [id, arg(nextCode)]).outcome, "ok");
  assert.equal(participant("read", [nextToken]).outcome, "missing");
  const dataset = call("export", [id]).data;
  assert.equal(dataset.records.length, 2);
  assert.equal(
    sql(
      "SELECT count(*) FROM public.research_study_export_audit WHERE study_id=" +
        id,
    ),
    "1",
  );
  assert.equal(
    sql(
      "SELECT has_table_privilege('helpinsights_app','public.research_study_export_audit','select,insert,update,delete')",
    ),
    "f",
  );
  assert.equal(
    dataset.records[0].participantKey,
    dataset.records[1].participantKey,
  );
  assert.deepEqual(
    dataset.records.map((r: { wave: number }) => r.wave),
    [1, 2],
  );
  assert.ok(!JSON.stringify(dataset).includes(code));
  const other = create(config);
  const otherId = arg(other.data.id);
  assert.equal(record(otherId, 1, { score: 2 }).outcome, "accepted");
  assert.notEqual(
    call("export", [otherId]).data.records[0].participantKey,
    dataset.records[0].participantKey,
  );
  assert.equal(call("withdraw", [id, arg(code)]).outcome, "ok");
  assert.equal(call("export", [id]).data.records.length, 0);
  assert.equal(record(id, 1, { score: 3 }).outcome, "withdrawn");
  assert.equal(call("export", [otherId]).data.records.length, 1);
  assert.equal(call("dispose", [otherId]).outcome, "not_due");
  assert.equal(
    sql(
      "SELECT count(*) FROM public.responses WHERE survey_version_id IN (" +
        versions.map(arg).join(",") +
        ")",
    ),
    "0",
  );
  sql(
    "UPDATE public.research_studies SET expires_at=now()-interval '1 minute',created_at=now()-interval '8 days' WHERE id=" +
      otherId,
  );
  assert.equal(record(otherId, 2, { score: 3 }).outcome, "expired");
  assert.equal(call("export", [otherId]).outcome, "expired");
  sql(
    `INSERT INTO public.retention_holds(survey_id,approved_by,reason,evidence_reference,applied_at,expires_at) SELECT '${survey}',user_id,'research',gen_random_uuid(),now(),now()+interval '1 day' FROM public.workspace_memberships WHERE workspace_id='${workspace}' AND role='owner';`,
  );
  assert.equal(call("dispose", [otherId]).outcome, "held");
  const heldStudy = create(config),
    heldId = arg(heldStudy.data.id);
  const heldCode = arg(randomUUID()),
    heldToken = digest(randomBytes(32));
  assert.equal(call("issue_link", [heldId, heldCode, heldToken]).outcome, "ok");
  assert.equal(
    participant("record", [heldToken, "1", json({ score: 3 })]).outcome,
    "accepted",
  );
  assert.equal(call("withdraw", [heldId, heldCode]).outcome, "ok");
  assert.equal(call("withdraw", [heldId, heldCode]).outcome, "ok");
  assert.equal(participant("read", [heldToken]).outcome, "missing");
  assert.equal(
    call("record", [heldId, "2", heldCode, json({ score: 3 })]).outcome,
    "withdrawn",
  );
  assert.equal(
    sql(
      "SELECT count(*) FROM public.research_study_records WHERE study_id=" +
        heldId,
    ),
    "1",
  );
  assert.deepEqual(call("export", [heldId]).data.records, []);
  assert.equal(
    sql(`SELECT public.study_purge_withdrawn(${arg(workspace)},${heldId},25)`),
    "0",
  );
  sql(
    `UPDATE public.retention_holds SET applied_at=now()-interval '2 days', expires_at=now()-interval '1 day' WHERE survey_id='${survey}'`,
  );
  assert.equal(
    sql(`SELECT public.study_purge_withdrawn(${arg(workspace)},${heldId},25)`),
    "1",
  );
  assert.equal(
    sql(
      "SELECT count(*) FROM public.research_study_records WHERE study_id=" +
        heldId,
    ),
    "0",
  );
  assert.equal(call("enroll", [heldId, heldCode]).outcome, "withdrawn");
  assert.equal(call("dispose", [otherId]).outcome, "ok");
  assert.equal(call("read", [otherId]).outcome, "missing");
  await t.test(
    "separate PostgreSQL clients serialize conflicting answers and sticky withdrawal",
    async () => {
      const container = fixture.stack
        .compose("ps", "--quiet", "postgres")
        .trim();
      const participantCode = arg(randomUUID());
      const prefix = proof(session) + "," + arg(workspace) + "," + id;
      const run = async (expression: string) => {
        const { stdout } = await promisify(execFile)("docker", [
          "--context",
          process.env.HELPINSIGHTS_TEST_CONTEXT!,
          "exec",
          container,
          "psql",
          "-XAtq",
          "-v",
          "ON_ERROR_STOP=1",
          "-U",
          "helpinsights",
          "-d",
          "helpinsights",
          "-c",
          "SET ROLE helpinsights_app; SELECT (" + expression + ")->>'outcome'",
        ]);
        return stdout.trim();
      };
      const observation = (value: number) =>
        "public.study_record(" +
        prefix +
        ",1," +
        participantCode +
        "," +
        json({ score: value }) +
        ")";
      assert.deepEqual(
        (
          await Promise.all([2, 3, 3, 2].map((v) => run(observation(v))))
        ).sort(),
        ["accepted", "conflict", "conflict", "retry"],
      );
      const [removed, pending] = await Promise.all([
        run("public.study_withdraw(" + prefix + "," + participantCode + ")"),
        run(observation(3)),
      ]);
      assert.equal(removed, "ok");
      assert.ok(["withdrawn", "retry", "conflict"].includes(pending));
      assert.equal(await run(observation(3)), "withdrawn");
      assert.equal(call("export", [id]).data.records.length, 0);
    },
  );
  // A real bounded snapshot refusal must not create an access audit or build a large download.
  const wide = create({
    ...config,
    scales: Array.from({ length: 60 }, (_, index) => ({
      code: "scale_" + index,
      label: "Practice " + index,
      items: [{ code: "score", reverse: false }],
      method: "sum",
      minAnswered: 1,
    })),
  });
  const wideId = arg(wide.data.id);
  for (const [studyId, count] of [
    [id, 10001],
    [wideId, 3847],
  ] as const) {
    sql(`WITH active AS (
      INSERT INTO public.research_study_participants(study_id,code_digest)
      SELECT ${studyId},sha256(uuid_send(gen_random_uuid())) FROM generate_series(1,${count}) RETURNING study_id,participant_key
    ) INSERT INTO public.research_study_records(study_id,participant_key,wave,answers)
      SELECT study_id,participant_key,1,'{"score":2}' FROM active`);
    const audit = () =>
      sql(
        "SELECT count(*) FROM public.research_study_export_audit WHERE study_id=" +
          studyId,
      );
    const original = audit();
    assert.equal(call("export", [studyId]).outcome, "too_large");
    assert.equal(audit(), original);
    sql(
      "UPDATE public.research_studies SET expires_at=now()-interval '1 minute',created_at=now()-interval '8 days' WHERE id=" +
        studyId,
    );
    assert.equal(call("dispose", [studyId]).outcome, "ok");
  }
});
