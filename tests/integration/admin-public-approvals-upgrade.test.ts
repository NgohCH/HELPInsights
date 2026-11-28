import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { surveyFixture } from "../fixtures/survey.ts";

test("migration 027 preserves Classroom, existing approval history and creator tool policy", () => {
  const { sql, stack } = surveyFixture();
  const database =
    "public_approval_upgrade_" + randomUUID().replaceAll("-", "");
  sql("CREATE DATABASE " + database);
  try {
    const output = stack.compose(
      "run",
      "--rm",
      "--no-deps",
      "-e",
      "UPGRADE_DATABASE=" + database,
      "--entrypoint",
      "node",
      "migrate",
      "--input-type=module",
      "-e",
      `
      import assert from "node:assert/strict";
      import { randomBytes } from "node:crypto";
      import pg from "pg";
      import { loadMigrations, migrate } from "./packages/database/migrate.ts";
      const url = new URL(process.env.DATABASE_URL);
      url.pathname = "/" + process.env.UPGRADE_DATABASE;
      const pool = new pg.Pool({ connectionString: url.href });
      const client = await pool.connect();
      const one = async (sql, parameters) => (await client.query(sql, parameters)).rows[0];
      try {
        const all = await loadMigrations();
        assert.equal(all[25].name, "026-live-classroom.sql");
        assert.equal(all[26]?.name, "027-admin-public-creator-approvals.sql");
        await migrate(pool, all.slice(0, 26));
        const ledger = "SELECT name, checksum FROM public.schema_migrations ORDER BY name";
        const previous = (await client.query(ledger)).rows;
        const { id: actor } = await one("INSERT INTO public.users (display_name) VALUES ('Synthetic owner') RETURNING id");
        const { id: organisation } = await one("INSERT INTO public.organisations (name) VALUES ('Synthetic organisation') RETURNING id");
        const { id: workspace } = await one("INSERT INTO public.workspaces (organisation_id, name) VALUES ($1, 'Synthetic workspace') RETURNING id", [organisation]);
        const proof = randomBytes(32);
        const publicProof = randomBytes(32);
        const issuer = "https://public.synthetic.test";
        await client.query("INSERT INTO public.workspace_memberships VALUES ($1, $2, 'owner')", [workspace, actor]);
        await client.query("INSERT INTO public.system_administrators VALUES ($1)", [actor]);
        await client.query("INSERT INTO public.institutional_principal_bindings (issuer, subject, user_id) VALUES ('https://university.synthetic.test', 'operator', $1)", [actor]);
        await client.query("SELECT public.issue_university_session('https://university.synthetic.test', 'operator', $1)", [proof]);
        await client.query("UPDATE public.creator_tool_settings SET mode = 'approved' WHERE tool = 'template-copy'");
        await client.query("INSERT INTO public.creator_tool_grants (tool, workspace_id, subject_type, subject_id) VALUES ('template-copy', $1, 'user', $2)", [workspace, actor]);
        const grant = "INSERT INTO public.public_creator_approvals (issuer, subject, user_id, workspace_id, approved_by) VALUES ($1, $2, $3, $4, $3) RETURNING id";
        const { id: oldRevoked } = await one(grant, [issuer, "previous", actor, workspace]);
        await client.query("UPDATE public.public_creator_approvals SET revoked_by = $1, revoked_at = now() WHERE id = $2", [actor, oldRevoked]);
        const { id: oldActive } = await one(grant, [issuer, "active", actor, workspace]);
        await client.query("SELECT public.issue_public_creator_session($1, 'active', $2)", [issuer, publicProof]);
        const snapshot = (await client.query("SELECT * FROM public.public_creator_approvals ORDER BY id")).rows;

        await migrate(pool, all);
        await migrate(pool, all);
        const current = (await client.query(ledger)).rows;
        assert.deepEqual(current.slice(0, 26), previous);
        assert.equal(current[26].checksum, all[26].checksum);
        assert.deepEqual((await client.query("SELECT * FROM public.public_creator_approvals ORDER BY id")).rows, snapshot);

        await client.query("SET ROLE helpinsights_app");
        await assert.rejects(client.query("SELECT subject FROM public.public_creator_approvals"), { code: "42501" });
        assert.equal((await one("SELECT public.template_copy_allowed($1, $2) AS allowed", [proof, workspace])).allowed, true);
        assert.equal((await one("SELECT id FROM public.resolve_session($1)", [proof])).id, actor);
        assert.equal((await one("SELECT id FROM public.resolve_public_creator_session($1, $2)", [publicProof, issuer])).id, actor);
        const listing = "SELECT public.read_public_creator_approvals($1, $2) AS approvals";
        assert.equal((await one(listing, [randomBytes(32), issuer])).approvals, null);
        assert.deepEqual(
          (await one(listing, [proof, issuer])).approvals.map(({ id, revokedBy }) => [id, revokedBy]),
          [[oldActive, null], [oldRevoked, actor]],
        );
        console.log("Migration 027 preserves the seeded public approval and tool-policy records");
      } finally {
        client.release(true);
        await pool.end();
      }`,
    );
    assert.match(
      output,
      /Migration 027 preserves the seeded public approval and tool-policy records/,
    );
  } finally {
    sql("DROP DATABASE " + database);
  }
});
