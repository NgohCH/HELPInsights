import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { definition } from "../fixtures/survey.ts";
import { runningTestStack } from "../../scripts/test-docker.ts";

test("migrations 042 and 043 preserve earlier closures and restore opted-in notices in their workspace", () => {
  const stack = runningTestStack();
  const suffix = randomUUID().replaceAll("-", "");
  const before = "notice_upgrade_" + suffix;
  const restored = "notice_restore_" + suffix;
  const postgres = (...args: string[]) =>
    stack.compose("exec", "-T", "postgres", ...args).trim();
  const sql = (db: string, query: string) =>
    postgres(
      "psql",
      "-XAtq",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "helpinsights",
      "-d",
      db,
      "-c",
      query,
    );
  const apply = (count: number) =>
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
    import pg from 'pg';
    import assert from 'node:assert/strict';
    import {loadMigrations,migrate,hasCurrentSchema} from './packages/database/migrate.ts';
    const url=new URL(process.env.DATABASE_URL);
    url.pathname='/${before}';
    const pool=new pg.Pool({connectionString:url.href});
    try {
      const migrations=(await loadMigrations()).slice(0,${count});
      assert.equal(migrations[40].name,'041-response-limit-tool-policy.sql');
      if (${count}>=42) assert.equal(migrations[41].checksum,'e2627cb50878445b00f2bea6f62b0c28570f60fe3c74cdf6f85fafc68aa0e191');
      if (${count}===43) assert.equal(migrations[42].name,'043-owner-retention-inbox.sql');
      await migrate(pool,migrations);
      assert.equal(await hasCurrentSchema(pool,migrations),true);
    } finally { await pool.end(); }
  `,
    );
  const workspace = randomUUID();
  const policy = randomUUID();
  const seed = (mode: "open" | "invitation" | "research") => {
    const survey = randomUUID();
    const version = randomUUID();
    sql(
      before,
      `INSERT INTO public.surveys(id,workspace_id,title,privacy_mode,status,retention_policy_id)
        VALUES ('${survey}','${workspace}','Synthetic closure','anonymous','published','${policy}');
      INSERT INTO public.survey_versions(id,survey_id,version,definition,hash)
        VALUES ('${version}','${survey}',1,$fixture$${JSON.stringify(definition)}$fixture$::jsonb,repeat('a',64));
      INSERT INTO public.distributions(token_hash,survey_version_id,eligibility_mode)
        VALUES (decode(replace('${version}','-','') || replace('${version}','-',''),'hex'),'${version}','${mode === "research" ? "open" : mode}');
      ${
        mode === "research"
          ? `INSERT INTO public.research_consent_versions(survey_version_id,study_key,revision,notice)
        VALUES ('${version}','synthetic-consent-study',1,'Synthetic study consent')`
          : ""
      };
      UPDATE public.surveys SET status='closed' WHERE id='${survey}'`,
    );
    return survey;
  };
  const snapshot = `SELECT survey_id,due_at,expiry_at FROM public.owner_retention_notices ORDER BY survey_id`;
  const archive = "/tmp/" + before + ".dump";
  postgres("createdb", "-U", "helpinsights", before);
  try {
    apply(41);
    sql(
      before,
      `WITH org AS (INSERT INTO public.organisations(name) VALUES ('Synthetic institution') RETURNING id)
      INSERT INTO public.workspaces(id,organisation_id,name) SELECT '${workspace}',id,'Synthetic department' FROM org;
      INSERT INTO public.retention_policies(id,workspace_id,days_after_close) VALUES ('${policy}','${workspace}',30)`,
    );
    const old = seed("open");
    const oldState = `SELECT closed_at,expiry_at FROM public.surveys WHERE id='${old}'`;
    const priorDeadline = sql(before, oldState);
    apply(42);
    seed("open");
    assert.equal(sql(before, snapshot), "");
    assert.equal(
      sql(before, "SELECT notice_days IS NULL FROM public.retention_policies"),
      "t",
    );
    sql(
      before,
      `UPDATE public.retention_policies SET notice_days=7 WHERE id='${policy}'`,
    );
    for (const days of [0, 31]) {
      sql(
        before,
        `DO $$ BEGIN
        UPDATE public.retention_policies SET notice_days=${days} WHERE id='${policy}';
        RAISE EXCEPTION 'Invalid advance interval accepted';
      EXCEPTION WHEN check_violation THEN NULL; END $$`,
      );
    }
    seed("invitation");
    seed("research");
    assert.equal(sql(before, snapshot), "");
    const included = seed("open");
    apply(42);
    const expected = sql(before, snapshot);
    assert.equal(expected.split("|")[0], included);
    assert.equal(sql(before, oldState), priorDeadline);
    const workspaceSnapshot =
      "SELECT survey_id,workspace_id FROM public.owner_retention_notices ORDER BY survey_id";
    for (const revision of [42, 43]) {
      let expectedWorkspaces = "";
      if (revision === 43) {
        apply(43);
        apply(43);
        assert.equal(sql(before, snapshot), expected);
        assert.equal(
          sql(before, workspaceSnapshot),
          included + "|" + workspace,
        );
        const fresh = seed("open");
        expectedWorkspaces = [included, fresh]
          .sort()
          .map((id) => id + "|" + workspace)
          .join("\n");
        assert.equal(sql(before, workspaceSnapshot), expectedWorkspaces);
        sql(
          before,
          `DO $$ BEGIN UPDATE public.owner_retention_notices SET workspace_id=gen_random_uuid() WHERE survey_id='${fresh}';
          RAISE EXCEPTION 'Inconsistent workspace accepted'; EXCEPTION WHEN foreign_key_violation THEN NULL; END $$`,
        );
      }
      const beforeRestore = sql(before, snapshot);
      postgres("pg_dump", "-U", "helpinsights", "-Fc", "-f", archive, before);
      postgres("createdb", "-U", "helpinsights", restored);
      try {
        postgres(
          "pg_restore",
          "-U",
          "helpinsights",
          "--exit-on-error",
          "-d",
          restored,
          archive,
        );
        assert.equal(sql(restored, snapshot), beforeRestore);
        assert.equal(sql(restored, oldState), priorDeadline);
        if (revision === 43)
          assert.equal(sql(restored, workspaceSnapshot), expectedWorkspaces);
      } finally {
        postgres("dropdb", "-U", "helpinsights", restored);
      }
    }
  } finally {
    postgres("dropdb", "-U", "helpinsights", before);
  }
});
