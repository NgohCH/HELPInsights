import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { runningTestStack } from "../../scripts/test-docker.ts";

test("migration 029 preserves existing worker incidents and lets the application acknowledge their recoveries", () => {
  const { compose } = runningTestStack();
  const database = "helpinsights_notices_" + randomBytes(6).toString("hex");
  const postgres = (...args: string[]) =>
    compose("exec", "-T", "postgres", ...args);
  postgres("createdb", "-U", "helpinsights", database);
  try {
    const result = compose(
      "run",
      "--rm",
      "--no-deps",
      "--entrypoint",
      "node",
      "migrate",
      "--input-type=module",
      "-e",
      `
      import assert from 'node:assert/strict';
      import { randomUUID } from 'node:crypto';
      import pg from 'pg';
      import { hasCurrentSchema, loadMigrations, migrate } from './packages/database/migrate.ts';
      const [database] = process.argv.slice(1);
      assert.match(database, /^helpinsights_notices_[a-f0-9]{12}$/);
      const url = new URL(process.env.DATABASE_URL);
      url.pathname = '/' + database;
      const pool = new pg.Pool({ connectionString: url.href });
      try {
        const files = await loadMigrations();
        const baseline = files.slice(0, 28);
        assert.equal(baseline.at(-1).name, '028-classroom-persisted-scoring.sql');
        await migrate(pool, baseline);
        const ledger = () => pool.query('SELECT name, checksum FROM public.schema_migrations ORDER BY name');
        const before = (await ledger()).rows;
        const episode = randomUUID();
        const operator = randomUUID();
        await pool.query("INSERT INTO public.users (id, display_name) VALUES ($1, 'Synthetic notice operator')", [operator]);
        await pool.query("INSERT INTO public.platform_operations_memberships (user_id, role) VALUES ($1, 'operator')", [operator]);
        const worker = await pool.connect();
        try {
          await worker.query('BEGIN');
          await worker.query('SET LOCAL ROLE helpinsights_exporter');
          await worker.query("SELECT public.record_export_worker_recovery($1, now() - interval '1 minute')", [episode]);
          await worker.query('COMMIT');
        } finally {
          worker.release();
        }
        const incidents = () => pool.query(
          'SELECT * FROM public.operation_incidents WHERE episode_id = $1 ORDER BY state', [episode]
        );
        const { rows: original } = await incidents();
        assert.deepEqual(original.map(({ state }) => state), ['detected', 'recovered']);
        assert.equal(files[28]?.name, '029-worker-recovery-notices.sql');
        await migrate(pool, files);
        await migrate(pool, files);
        assert.equal(await hasCurrentSchema(pool, files), true);
        assert.deepEqual((await ledger()).rows.slice(0, 28), before);
        assert.deepEqual((await incidents()).rows, original);
        const app = await pool.connect();
        try {
          await app.query('BEGIN');
          await app.query('SET LOCAL ROLE helpinsights_app');
          await app.query("SELECT set_config('helpinsights.actor_id', $1, true)", [operator]);
          const acknowledged = await app.query(
            'SELECT * FROM public.acknowledge_worker_recovery($1)', [original[1].id]
          );
          assert.equal(acknowledged.rows[0].outcome, 'acknowledged');
          assert.deepEqual(acknowledged.rows[0].created_at, original[1].observed_at);
          await app.query('COMMIT');
        } finally {
          app.release();
        }
        const { rows } = await pool.query(
          'SELECT incident_id, operator_id FROM public.worker_recovery_receipts',
        );
        assert.deepEqual(rows, [{ incident_id: original[1].id, operator_id: operator }]);
        console.log('Migration 029 preserved worker incidents and their new receipt');
      } finally {
        await pool.end();
      }
      `,
      database,
    );
    assert.match(
      result,
      /Migration 029 preserved worker incidents and their new receipt/,
    );
  } finally {
    postgres("dropdb", "-U", "helpinsights", database);
  }
});
