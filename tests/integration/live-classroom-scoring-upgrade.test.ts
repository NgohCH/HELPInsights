import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { runningTestStack } from "../../scripts/test-docker.ts";
import { pollDefinition } from "../fixtures/live-poll.ts";

test("migration 028 backfills scored Classroom receipts and preserves unscored and Live Poll receipts", () => {
  const { compose } = runningTestStack();
  const database = "helpinsights_score_" + randomBytes(6).toString("hex");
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
      assert.match(database, /^helpinsights_score_[a-f0-9]{12}$/);
      const url = new URL(process.env.DATABASE_URL);
      url.pathname = '/' + database;
      const pool = new pg.Pool({ connectionString: url.href });
      try {
        const files = await loadMigrations();
        const baseline = files.slice(0, 27);
        assert.equal(baseline.at(-1).name, '027-admin-public-creator-approvals.sql');
        await migrate(pool, baseline);
        const ledger = () => pool.query('SELECT name, checksum FROM public.schema_migrations ORDER BY name');
        const beforeLedger = (await ledger()).rows;

        const { rows: [fixture] } = await pool.query(\`
          WITH org AS (
            INSERT INTO public.organisations (name) VALUES ('Synthetic score upgrade') RETURNING id
          ), workspace AS (
            INSERT INTO public.workspaces (organisation_id, name) SELECT id, 'Score workspace' FROM org RETURNING id
          ), retention AS (
            INSERT INTO public.retention_policies (workspace_id, days_after_close)
            SELECT id, 90 FROM workspace RETURNING id, workspace_id
          ), survey AS (
            INSERT INTO public.surveys (workspace_id, retention_policy_id, title, privacy_mode, status)
            SELECT workspace_id, id, 'Score fixture', 'anonymous', 'published' FROM retention RETURNING id
          ), version AS (
            INSERT INTO public.survey_versions (survey_id, version, definition, hash)
            SELECT id, 1, $1::jsonb, repeat('0', 64) FROM survey RETURNING id
          ), distribution AS (
            INSERT INTO public.distributions (token_hash, survey_version_id) SELECT $2, id FROM version
          ), host AS (
            INSERT INTO public.users (display_name) VALUES ('Synthetic presenter') RETURNING id
          )
          SELECT version.id AS version, host.id AS host FROM version CROSS JOIN host
        \`, [definition, randomBytes(32)]);

        async function room(mode, privateScoring) {
          const { rows: [session] } = await pool.query(
            "INSERT INTO public.live_sessions (quiz_version_id, host_id, mode, pin_hash, state, revision, question_position, question_revision) " +
            "VALUES ($1, $2, $3, $4, 'running', 3, 1, 3) RETURNING id",
            [fixture.version, fixture.host, mode, randomBytes(32)]
          );
          if (mode === 'classroom_learning') {
            await pool.query(
              'INSERT INTO public.live_classroom_rules (session_id, private_scoring, questions) VALUES ($1, $2, $3)',
              [session.id, privateScoring, privateScoring ? {
                rating: { correctOptionCode: 'useful', explanation: 'Explain the example.' },
                venue: { correctOptionCode: 'not_useful' },
              } : {}]
            );
          }
          return session.id;
        }

        const scored = await room('classroom_learning', true);
        const unscored = await room('classroom_learning', false);
        const poll = await room('live_poll', false);
        const vote = (executor, session, proof, option, key) => executor.query(
          "SELECT * FROM public.submit_live_room_answer($1, $2, 'rating', 3, $3, $4, false, true)",
          [session, proof, option, key]
        );
        async function seedVote(session, option, points) {
          const proof = randomBytes(32);
          const key = randomUUID();
          await pool.query('INSERT INTO public.live_participants (session_id, token_hash) VALUES ($1, $2)', [session, proof]);
          const { rows: [receipt] } = await vote(pool, session, proof, option, key);
          assert.equal(receipt.result, 'accepted');
          return { session, proof, option, key, points, receipt };
        }
        const fixtures = [
          await seedVote(scored, 'useful', 1),
          await seedVote(scored, 'not_useful', 0),
          await seedVote(unscored, 'useful', null),
          await seedVote(poll, 'not_useful', null),
        ];

        assert.equal(files[27]?.name, '028-classroom-persisted-scoring.sql', 'Classroom persisted score migration exists');
        await migrate(pool, files);
        await migrate(pool, files);
        assert.equal(await hasCurrentSchema(pool, files), true);
        assert.deepEqual((await ledger()).rows.slice(0, 27), beforeLedger);
        for (const row of fixtures) {
          const { rows } = await pool.query(
            'SELECT session_id, question_id, option_code, question_revision, accepted_at, points, rule_version ' +
              'FROM public.live_poll_votes WHERE idempotency_key = $1',
            [row.key]
          );
          assert.deepEqual(rows, [{
            session_id: row.session,
            question_id: 'rating',
            option_code: row.option,
            question_revision: 3,
            accepted_at: row.receipt.acceptedAt,
            points: row.points,
            rule_version: row.points === null ? null : 'classroom_accuracy_v1',
          }]);
        }

        const app = await pool.connect();
        try {
          await app.query('BEGIN');
          await app.query('SET LOCAL ROLE helpinsights_app');
          const peek = async (session, proof) => (await app.query(
            'SELECT public.read_live_room_snapshot($1, $2, false, false, true) AS room',
            [session, proof]
          )).rows[0].room;
          const before = await peek(scored, fixtures[0].proof);
          assert.equal(before.yourScore, undefined);
          const grants = await app.query(
            "SELECT has_column_privilege('public.live_poll_votes', 'points', 'SELECT') AS points, " +
              "has_column_privilege('public.live_poll_votes', 'rule_version', 'SELECT') AS rule"
          );
          assert.deepEqual(grants.rows, [{ points: false, rule: false }]);
          await pool.query('UPDATE public.live_sessions SET question_closed = true WHERE id = $1', [scored]);
          await pool.query('UPDATE public.live_classroom_rules SET explanation_position = 1 WHERE session_id = $1', [scored]);
          for (const fixture of fixtures) {
            const own = await peek(fixture.session, fixture.proof);
            assert.equal(own.yourScore, fixture.points ?? undefined);
            assert.doesNotMatch(JSON.stringify(own), /correctOptionCode|rule_version|participantToken/);
            const replay = await vote(app, fixture.session, fixture.proof, fixture.option, fixture.key);
            assert.deepEqual(replay.rows, [{ ...fixture.receipt, result: 'replayed' }]);
          }
          assert.equal(await peek(scored, fixtures[2].proof), null);
          await app.query('COMMIT');
        } catch (failure) {
          await app.query('ROLLBACK');
          throw failure;
        } finally {
          app.release();
        }
        console.log('Classroom score backfill and guest projection verified');
      } finally {
        await pool.end();
      }
      `,
      database,
      JSON.stringify(pollDefinition),
    );
    assert.match(
      result,
      /Classroom score backfill and guest projection verified/,
    );
  } finally {
    postgres("dropdb", "-U", "helpinsights", database);
  }
});
