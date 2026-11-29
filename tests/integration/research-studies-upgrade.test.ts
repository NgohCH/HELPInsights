import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { runningTestStack } from "../../scripts/test-docker.ts";

test("043 upgrades without linking anonymous receipts; restoring an older study backup replays later withdrawal and disposal", () => {
  const stack = runningTestStack();
  const suffix = randomUUID().replaceAll("-", "");
  const source = "study_upgrade_" + suffix;
  const restored = "study_restore_" + suffix;
  const archive = "/tmp/" + source + ".dump";
  const pg = (...args: string[]) =>
    stack.compose("exec", "-T", "postgres", ...args).trim();
  const sql = (db: string, q: string) =>
    pg(
      "psql",
      "-XAtq",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "helpinsights",
      "-d",
      db,
      "-c",
      q,
    );
  const migrate = (count: number) =>
    stack.compose(
      "run",
      "--rm",
      "--no-deps",
      "--entrypoint",
      "node",
      "migrate",
      "--input-type=module",
      "-e",
      `
    import assert from 'node:assert/strict'; import pg from 'pg';
    import {loadMigrations,migrate,hasCurrentSchema} from './packages/database/migrate.ts';
    const url=new URL(process.env.DATABASE_URL);url.pathname='/${source}';const pool=new pg.Pool({connectionString:url.href});
    try {const files=(await loadMigrations()).slice(0,${count});assert.equal(files[42].name,'043-owner-retention-inbox.sql');await migrate(pool,files);assert.equal(await hasCurrentSchema(pool,files),true);}finally{await pool.end()}`,
    );
  const org = randomUUID(),
    w = randomUUID(),
    u = randomUUID(),
    s = randomUUID(),
    v = randomUUID(),
    policy = randomUUID();
  const session = "decode(repeat('34',32),'hex')";
  const code = randomUUID();
  const config = {
    title: "Synthetic archive",
    clearanceReference: "SYN-BOARD-44",
    retentionPolicyId: policy,
    retentionDays: 7,
    assignmentSeed: "archive",
    arms: ["A", "B"],
    items: [{ code: "score", label: "Score", min: 1, max: 5 }],
    scales: [],
    waves: [{ wave: 1, label: "Baseline", surveyVersionId: v }],
  };
  const snapshot = `SELECT id,survey_version_id,answers,encode(payload_hash,'hex'),accepted_at FROM public.responses WHERE survey_version_id='${v}'`;
  const study = (db: string, op: string, args: string) =>
    JSON.parse(
      sql(
        db,
        `SET ROLE helpinsights_app; SELECT public.study_${op}(${session},'${w}'${args ? "," + args : ""})`,
      ),
    );
  pg("createdb", "-U", "helpinsights", source);
  try {
    migrate(43);
    sql(
      source,
      `INSERT INTO public.organisations(id,name) VALUES('${org}','Synthetic institute');
    INSERT INTO public.workspaces(id,organisation_id,name) VALUES('${w}','${org}','Synthetic faculty');
    INSERT INTO public.users(id,display_name) VALUES('${u}','Synthetic researcher');
    INSERT INTO public.workspace_memberships VALUES('${w}','${u}','owner');
    INSERT INTO public.retention_policies(id,workspace_id,days_after_close) VALUES('${policy}','${w}',7);
    INSERT INTO public.surveys(id,workspace_id,title,privacy_mode,status,retention_policy_id) VALUES('${s}','${w}','Synthetic survey','anonymous','published','${policy}');
    INSERT INTO public.survey_versions(id,survey_id,version,definition,hash) VALUES('${v}','${s}',1,'{"pages":[{"questions":[{"type":"rating","code":"score"}]}]}',repeat('a',64));
    INSERT INTO public.distributions(token_hash,survey_version_id,eligibility_mode) VALUES(sha256(uuid_send('${v}')),'${v}','open');
    INSERT INTO public.responses(survey_version_id,answers,retry_key_hash,payload_hash) VALUES('${v}','[]',decode(repeat('12',32),'hex'),decode(repeat('23',32),'hex'));
    INSERT INTO public.institutional_principal_bindings(issuer,subject,user_id) VALUES('http://oidc-simulator:3002','${u}','${u}');
    SET ROLE helpinsights_identity; SELECT public.issue_university_session('http://oidc-simulator:3002','${u}',${session});`,
    );
    const before = sql(source, snapshot);
    migrate(44);
    migrate(44);
    assert.equal(sql(source, snapshot), before);
    assert.equal(
      sql(
        source,
        `SELECT mode FROM public.creator_tool_settings WHERE tool='research-studies'`,
      ),
      "off",
    );
    sql(
      source,
      `UPDATE public.creator_tool_settings SET mode='university' WHERE tool='research-studies'`,
    );
    const create = () =>
      study(source, "create", `'${JSON.stringify(config)}'::jsonb`).data
        .id as string;
    const first = create(),
      second = create();
    for (const id of [first, second])
      assert.equal(
        study(source, "record", `'${id}',1,'${code}','{"score":4}'::jsonb`)
          .outcome,
        "accepted",
      );
    const legacy = sql(
      source,
      "SELECT config FROM public.research_studies WHERE id='" + first + "'",
    );
    migrate(46);
    assert.equal(
      sql(
        source,
        "SELECT config FROM public.research_studies WHERE id='" + first + "'",
      ),
      legacy,
    );
    assert.equal(
      study(source, "read", `'${first}'`).data.items[0].measure,
      undefined,
    );
    const derived = create();
    assert.equal(
      study(source, "read", `'${derived}'`).data.items[0].measure,
      "ordinal",
    );
    const declared = {
      ...config,
      items: config.items.map((item) => ({ ...item, measure: "nominal" })),
    };
    assert.equal(
      study(source, "create", `'${JSON.stringify(declared)}'::jsonb`).data
        .items[0].measure,
      "nominal",
    );
    assert.equal(
      sql(
        source,
        `SELECT has_function_privilege('helpinsights_app','public.study_create_without_measure(bytea,uuid,jsonb)','execute')`,
      ),
      "f",
    );
    const linkDigest = "decode(repeat('ab',32),'hex')";
    assert.equal(
      study(source, "issue_link", `'${first}','${code}',${linkDigest}`).outcome,
      "ok",
    );
    const pinned = sql(
      source,
      "SELECT study_id,wave,survey_version_id,version_hash FROM public.research_study_waves ORDER BY study_id,wave",
    );
    migrate(49);
    assert.equal(
      sql(
        source,
        `SELECT config FROM public.research_studies WHERE id='${first}'`,
      ),
      legacy,
    );
    assert.deepEqual(study(source, "read", `'${first}'`).data.waveItemTypes, {
      "1": { score: "rating" },
    });
    const participantForm = JSON.parse(
      sql(
        source,
        `SET ROLE helpinsights_app; SELECT public.study_participant_read(${linkDigest})`,
      ),
    ).data;
    assert.deepEqual(participantForm.waveItemTypes, {
      "1": { score: "rating" },
    });
    assert.equal(Object.hasOwn(participantForm, "participantKey"), false);
    assert.equal(Object.hasOwn(participantForm, "clearanceReference"), false);
    assert.equal(
      sql(
        source,
        "SELECT has_function_privilege('helpinsights_app','public.study_wave_item_types(uuid)','execute')",
      ),
      "f",
    );
    pg("pg_dump", "-U", "helpinsights", "-Fc", "-f", archive, source);
    assert.equal(
      study(source, "withdraw", `'${first}','${code}'`).outcome,
      "ok",
    );
    sql(
      source,
      `UPDATE public.research_studies SET created_at=now()-interval '8 days',expires_at=now()-interval '1 day' WHERE id='${second}'`,
    );
    assert.equal(study(source, "dispose", `'${second}'`).outcome, "ok");
    const bundle = sql(
      source,
      `SELECT jsonb_agg(entry ORDER BY entry->>'kind') FROM (
       SELECT jsonb_build_object('kind','dispose','studyId',study_id,'workspaceId',workspace_id) entry FROM public.research_study_disposals WHERE workspace_id='${w}'
       UNION ALL SELECT jsonb_build_object('kind','withdraw','studyId',study_id,'workspaceId',workspace_id,'digest',encode(code_digest,'hex')) FROM public.research_study_withdrawals WHERE workspace_id='${w}') entries`,
    );
    assert.equal(JSON.parse(bundle).length, 2);
    pg("createdb", "-U", "helpinsights", restored);
    try {
      pg(
        "pg_restore",
        "-U",
        "helpinsights",
        "--exit-on-error",
        "-d",
        restored,
        archive,
      );
      assert.equal(sql(restored, snapshot), before);
      assert.equal(
        sql(
          restored,
          "SELECT public.study_participant_read(" +
            linkDigest +
            ")->>'outcome'",
        ),
        "ok",
      );
      assert.equal(
        sql(
          restored,
          "SELECT study_id,wave,survey_version_id,version_hash FROM public.research_study_waves ORDER BY study_id,wave",
        ),
        pinned,
      );
      assert.equal(
        sql(restored, "SELECT count(*) FROM public.research_study_records"),
        "2",
      );
      assert.equal(
        sql(
          restored,
          `SELECT has_function_privilege('helpinsights_app','public.study_reconcile_tombstones(uuid,jsonb)','execute'),has_table_privilege('helpinsights_app','public.research_study_withdrawals','select')`,
        ),
        "f|f",
      );
      // A current legal hold restored before erasure reconciliation must preserve the withdrawn physical rows.
      sql(
        restored,
        `INSERT INTO public.retention_holds(survey_id,approved_by,reason,evidence_reference,applied_at,expires_at)
        VALUES('${s}','${u}','legal',gen_random_uuid(),now(),now()+interval '2 days')`,
      );
      const withdrawals = JSON.stringify(
        JSON.parse(bundle).filter(
          (entry: { kind: string }) => entry.kind === "withdraw",
        ),
      );
      assert.equal(
        sql(
          restored,
          `SELECT public.study_reconcile_tombstones('${w}','${withdrawals}'::jsonb)`,
        ),
        "1",
      );
      assert.equal(
        sql(
          restored,
          `SELECT count(*) FROM public.research_study_records WHERE study_id='${first}'`,
        ),
        "1",
      );
      assert.equal(
        study(restored, "export", `'${first}'`).data.records.length,
        0,
      );
      assert.equal(
        sql(
          restored,
          `SELECT public.study_purge_withdrawn('${w}','${first}',1)`,
        ),
        "0",
      );
      sql(
        restored,
        `UPDATE public.retention_holds SET applied_at=now()-interval '2 days',expires_at=now()-interval '1 day' WHERE survey_id='${s}'`,
      );
      for (let i = 0; i < 2; i++)
        assert.equal(
          sql(
            restored,
            `SELECT public.study_reconcile_tombstones('${w}','${bundle}'::jsonb)`,
          ),
          "2",
        );
      assert.equal(
        study(restored, "export", `'${first}'`).data.records.length,
        0,
      );
      assert.equal(
        study(restored, "enroll", `'${first}','${code}'`).outcome,
        "withdrawn",
      );
      assert.equal(study(restored, "read", `'${second}'`).outcome, "missing");
      assert.equal(
        sql(
          restored,
          "SELECT public.study_participant_read(" +
            linkDigest +
            ")->>'outcome'",
        ),
        "missing",
      );
      assert.equal(study(restored, "dispose", `'${second}'`).outcome, "ok");
      assert.equal(sql(restored, snapshot), before);
    } finally {
      pg("dropdb", "-U", "helpinsights", restored);
    }
  } finally {
    pg("dropdb", "-U", "helpinsights", source);
  }
});
