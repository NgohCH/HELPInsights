import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { runningTestStack } from "../../scripts/test-docker.ts";
import { pollDefinition } from "../fixtures/live-poll.ts";

test("the Classroom migration preserves a seeded Live Poll room and its existing answer receipt", () => {
  const { compose } = runningTestStack();
  const database = "helpinsights_classroom_" + randomBytes(6).toString("hex");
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
      import { randomBytes, randomUUID } from 'node:crypto';
      import pg from 'pg';
      import { hasCurrentSchema, loadMigrations, migrate } from './packages/database/migrate.ts';
      const [database, definition] = process.argv.slice(1);
      assert.match(database, /^helpinsights_classroom_[a-f0-9]{12}$/);
      const url = new URL(process.env.DATABASE_URL);
      url.pathname = '/' + database;
      const pool = new pg.Pool({ connectionString: url.href });
      try {
        const migrations = await loadMigrations();
        const index = migrations.findIndex(({ name }) => name === '026-live-classroom.sql');
        assert.ok(index > 0);
        const previous = migrations.slice(0, index);
        assert.equal(previous.at(-1).name, '025-public-creator-sessions.sql');
        await migrate(pool, previous);
        const ledger = () => pool.query('SELECT name, checksum FROM public.schema_migrations ORDER BY name');
        const historical = (await ledger()).rows;
        const proof = randomBytes(32);
        const hostProof = randomBytes(32);
        const lobbyPin = randomBytes(32);
        const key = randomUUID();
        const { rows: [room] } = await pool.query(\`
          WITH org AS (
            INSERT INTO public.organisations (name) VALUES ('Synthetic Classroom upgrade') RETURNING id
          ), workspace AS (
            INSERT INTO public.workspaces (organisation_id, name) SELECT id, 'Upgrade workspace' FROM org RETURNING id
          ), retention AS (
            INSERT INTO public.retention_policies (workspace_id, days_after_close) SELECT id, 90 FROM workspace RETURNING id, workspace_id
          ), survey AS (
            INSERT INTO public.surveys (workspace_id, retention_policy_id, title, privacy_mode, status)
            SELECT workspace_id, id, 'Preserved poll', 'anonymous', 'published' FROM retention RETURNING id
          ), version AS (
            INSERT INTO public.survey_versions (survey_id, version, definition, hash)
            SELECT id, 1, $1::jsonb, repeat('0', 64) FROM survey RETURNING id
          ), distribution AS (
            INSERT INTO public.distributions (token_hash, survey_version_id) SELECT $2, id FROM version
          ), host AS (
            INSERT INTO public.users (display_name) VALUES ('Synthetic host') RETURNING id
          )
          INSERT INTO public.live_sessions (quiz_version_id, host_id, mode, pin_hash, state, revision, question_position, question_revision)
          SELECT version.id, host.id, 'live_poll', $3, 'running', 3, 1, 3 FROM version CROSS JOIN host
          RETURNING id, quiz_version_id, host_id
        \`, [definition, randomBytes(32), randomBytes(32)]);
        await pool.query(
          "INSERT INTO public.workspace_memberships (workspace_id, user_id, role) " +
            "SELECT s.workspace_id, $2, 'owner' FROM public.survey_versions v JOIN public.surveys s ON s.id = v.survey_id WHERE v.id = $1",
          [room.quiz_version_id, room.host_id]
        );
        await pool.query(
          "INSERT INTO public.sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')",
          [hostProof, room.host_id]
        );
        const { rows: [lobby] } = await pool.query(
          "INSERT INTO public.live_sessions (quiz_version_id, host_id, mode, pin_hash) VALUES ($1, $2, 'live_poll', $3) RETURNING id",
          [room.quiz_version_id, room.host_id, lobbyPin]
        );
        await pool.query('INSERT INTO public.live_participants (session_id, token_hash) VALUES ($1, $2)', [room.id, proof]);
        const ballot = (executor = pool) => executor.query(
          "SELECT * FROM public.submit_live_room_answer($1, $2, 'rating', 3, 'useful', $3, false)",
          [room.id, proof, key]
        );
        const { rows: [accepted] } = await ballot();
        assert.equal(accepted.result, 'accepted');
        const snapshot = (executor = pool) => executor.query('SELECT public.read_live_room_snapshot($1, $2, false, false) AS room', [room.id, proof]);
        const before = (await snapshot()).rows;
        assert.equal(before[0].room.hasVoted, true);
        await migrate(pool, migrations);
        await migrate(pool, migrations);
        assert.equal(await hasCurrentSchema(pool, migrations), true);
        assert.deepEqual((await ledger()).rows.slice(0, index), historical);
        const app = await pool.connect();
        try {
          await app.query('BEGIN');
          await app.query('SET LOCAL ROLE helpinsights_app');
          assert.deepEqual((await app.query('SELECT current_user AS role')).rows, [{ role: 'helpinsights_app' }]);
          assert.deepEqual((await snapshot(app)).rows, before);
          assert.deepEqual((await ballot(app)).rows, [{ ...accepted, result: 'replayed' }]);
          const { rows: admitted } = await app.query(
            'SELECT id, mode FROM public.join_live_room($1, $2, false)',
            [lobbyPin, randomBytes(32)]
          );
          assert.deepEqual(admitted, [{ id: lobby.id, mode: 'live_poll' }]);
          const { rows: command } = await app.query(
            "SELECT public.command_live_room($1, $2, 3, 'pause', false) AS result",
            [hostProof, room.id]
          );
          assert.deepEqual(command, [{ result: 'accepted' }]);
          const { rows: grants } = await app.query(
            "SELECT name, has_function_privilege(current_user, name, 'EXECUTE') AS allowed " +
              "FROM unnest($1::text[]) AS functions(name)",
            [[
              'public.command_existing_live_room(bytea,uuid,integer,text,boolean)',
              'public.read_existing_live_room_snapshot(uuid,bytea,boolean,boolean)',
            ]]
          );
          assert.equal(grants.length, 2);
          assert.ok(grants.every(({ allowed }) => allowed === false));
          await app.query('COMMIT');
        } catch (failure) {
          await app.query('ROLLBACK');
          throw failure;
        } finally {
          app.release();
        }
        console.log('Application role can use legacy wrappers without access to renamed functions');
      } finally {
        await pool.end();
      }
      `,
      database,
      JSON.stringify(pollDefinition),
    );
    assert.match(
      result,
      /Application role can use legacy wrappers without access to renamed functions/,
    );
  } finally {
    postgres("dropdb", "-U", "helpinsights", database);
  }
});
