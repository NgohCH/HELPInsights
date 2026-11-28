import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { surveyFixture } from "../fixtures/survey.ts";

test("migration 025 preserves seeded University and development sessions and isolates public proofs", () => {
  const { stack, sql } = surveyFixture();
  const database = "public_creator_upgrade_" + randomUUID().replaceAll("-", "");
  sql("CREATE DATABASE " + database);
  try {
    const result = stack.compose(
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
      const one = async (statement, values) => (await client.query(statement, values)).rows[0];
      try {
        const all = await loadMigrations();
        const base = all.slice(0, 24);
        await migrate(pool, base);
        const ledger = "SELECT name, checksum FROM public.schema_migrations ORDER BY name";
        const previous = (await client.query(ledger)).rows;
        const { id: actor } = await one("INSERT INTO public.users (display_name) VALUES ('Synthetic creator') RETURNING id");
        const { id: org } = await one("INSERT INTO public.organisations (name) VALUES ('Synthetic organisation') RETURNING id");
        const { id: workspace } = await one("INSERT INTO public.workspaces (organisation_id, name) VALUES ($1, 'Synthetic workshop') RETURNING id", [org]);
        await client.query("INSERT INTO public.workspace_memberships VALUES ($1, $2, 'editor')", [workspace, actor]);
        await client.query("INSERT INTO public.system_administrators VALUES ($1)", [actor]);
        const legacy = randomBytes(32);
        const university = randomBytes(32);
        const external = randomBytes(32);
        await client.query("INSERT INTO public.sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [legacy, actor]);
        await client.query("INSERT INTO public.institutional_principal_bindings (issuer, subject, user_id) VALUES ('https://university.synthetic.test', 'creator', $1)", [actor]);
        assert.equal((await one("SELECT public.issue_university_session('https://university.synthetic.test', 'creator', $1) AS issued", [university])).issued, true);
        assert.equal(all[24]?.name, "025-public-creator-sessions.sql");
        await migrate(pool, all);
        await migrate(pool, all);
        const current = (await client.query(ledger)).rows;
        assert.deepEqual(current.slice(0, 24), previous);
        assert.equal(current[24].checksum, all[24].checksum);

        await client.query("SET ROLE helpinsights_identity");
        const issue = () => one("SELECT public.issue_public_creator_session('https://public.synthetic.test', 'creator', $1) AS issued", [external]);
        assert.equal((await issue()).issued, false);
        await assert.rejects(client.query("SELECT * FROM public.public_creator_approvals"), { code: "42501" });
        await client.query("RESET ROLE");
        await client.query("INSERT INTO public.public_creator_approvals (issuer, subject, user_id, workspace_id, approved_by) VALUES ('https://public.synthetic.test', 'creator', $1, $2, $1)", [actor, workspace]);
        await client.query("SET ROLE helpinsights_identity");
        assert.equal((await issue()).issued, true);
        await client.query("SET ROLE helpinsights_app");
        await assert.rejects(issue(), { code: "42501" });
        await assert.rejects(client.query("SELECT * FROM public.public_creator_sessions"), { code: "42501" });
        assert.equal((await one("SELECT id FROM public.resolve_session($1)", [legacy])).id, actor);
        assert.equal((await one("SELECT id FROM public.resolve_session($1)", [university])).id, actor);
        assert.equal(await one("SELECT id FROM public.resolve_session($1)", [external]), undefined);
        const universityKind = (proof) => one("SELECT public.is_university_browser_session($1) AS valid", [proof]);
        assert.equal((await universityKind(university)).valid, true);
        assert.equal((await universityKind(legacy)).valid, false);
        assert.equal((await universityKind(external)).valid, false);
        const publicKind = (issuer) => one("SELECT id, workspace_id FROM public.resolve_public_creator_session($1, $2)", [external, issuer]);
        assert.deepEqual(await publicKind("https://public.synthetic.test"), { id: actor, workspace_id: workspace });
        assert.equal(await publicKind("https://university.synthetic.test"), undefined);
        await client.query("RESET ROLE");
        await client.query("UPDATE public.public_creator_sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [external]);
        assert.equal(await publicKind("https://public.synthetic.test"), undefined);
        console.log("Migration 025 preserved legacy sessions and isolated public proofs");
      } finally {
        client.release(true);
        await pool.end();
      }`,
    );
    assert.match(
      result,
      /Migration 025 preserved legacy sessions and isolated public proofs/,
    );
  } finally {
    sql("DROP DATABASE " + database);
  }
});
