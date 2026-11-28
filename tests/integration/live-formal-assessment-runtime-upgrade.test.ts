import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { runningTestStack } from "../../scripts/test-docker.ts";
import { pollDefinition } from "../fixtures/live-poll.ts";

test("migration 034 preserves legacy Formal admissions and Live Poll receipts", () => {
  const { compose } = runningTestStack();
  const database =
    "helpinsights_formal_runtime_" + randomBytes(6).toString("hex");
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
      import { createHash, randomBytes, randomUUID } from 'node:crypto';
      import pg from 'pg';
      import { hasCurrentSchema, loadMigrations, migrate } from './packages/database/migrate.ts';
      const [database, definition] = process.argv.slice(1);
      assert.match(database, /^helpinsights_formal_runtime_[a-f0-9]{12}$/);
      const url = new URL(process.env.DATABASE_URL);
      url.pathname = '/' + database;
      const pool = new pg.Pool({ connectionString: url.href });
      try {
        const files = await loadMigrations();
        const baseline = files.slice(0, 33);
        assert.equal(baseline.at(-1).name, '033-synthetic-case-delivery-clock.sql');
        assert.equal(files[33]?.name, '034-live-formal-assessment-runtime.sql');
        const checksumLedger = baseline.map(({ name, checksum }) => name + ' ' + checksum).join('\\n');
        // Historical normalized migration checksums from the 033 migration baseline.
        assert.equal(createHash('sha256').update(checksumLedger).digest('hex'),
          '9c4723b200ab3292a39af69dfc9ca41b8402bdedd436afa5a0c8b2dde900f746');
        await migrate(pool, baseline);
        const ledger = () => pool.query('SELECT name, checksum, applied_at FROM public.schema_migrations ORDER BY name');
        const historical = (await ledger()).rows;

        const { rows: [fixture] } = await pool.query(\`
          WITH org AS (
            INSERT INTO public.organisations (name) VALUES ('Synthetic Formal runtime upgrade') RETURNING id
          ), workspace AS (
            INSERT INTO public.workspaces (organisation_id, name) SELECT id, 'Upgrade workspace' FROM org RETURNING id
          ), retention AS (
            INSERT INTO public.retention_policies (workspace_id, days_after_close)
            SELECT id, 90 FROM workspace RETURNING id, workspace_id
          ), surveys AS (
            INSERT INTO public.surveys (workspace_id, retention_policy_id, title, privacy_mode, status)
            SELECT workspace_id, id, title, 'anonymous', 'published' FROM retention
            CROSS JOIN unnest(ARRAY['Existing poll', 'University assessment']) AS labels(title)
            RETURNING id, title, workspace_id
          ), versions AS (
            INSERT INTO public.survey_versions (survey_id, version, definition, hash)
            SELECT id, 1, $1::jsonb, repeat('0', 64) FROM surveys RETURNING id, survey_id
          )
          SELECT surveys.workspace_id, surveys.id AS assessment, versions.id AS assessment_version,
              (SELECT v.id FROM versions v JOIN surveys s ON s.id = v.survey_id WHERE s.title = 'Existing poll') AS poll_version
          FROM versions JOIN surveys ON surveys.id = versions.survey_id WHERE surveys.title = 'University assessment'
        \`, [definition]);
        const host = randomUUID();
        const learner = randomUUID();
        const policy = randomUUID();
        const issuer = 'https://synthetic-university.invalid';
        await pool.query(
          "INSERT INTO public.users (id, display_name) VALUES ($1, 'Synthetic host'), ($2, 'Synthetic learner')",
          [host, learner]
        );
        await pool.query(
          "INSERT INTO public.workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
          [fixture.workspace_id, host]
        );
        await pool.query(
          'INSERT INTO public.institutional_principal_bindings (issuer, subject, user_id) ' +
            'SELECT $1, user_id::text, user_id FROM unnest($2::uuid[]) AS users(user_id)',
          [issuer, [host, learner]]
        );
        await pool.query(
          "INSERT INTO public.university_eligibility_policies (id, workspace_id, code, version, approved_at) VALUES " +
            "($1, $2, 'formal-runtime-upgrade', 1, now())",
          [policy, fixture.workspace_id]
        );
        await pool.query(
          "INSERT INTO public.university_eligibility_grants (policy_id, user_id, expires_at) " +
            "VALUES ($1, $2, now() + interval '1 hour')",
          [policy, learner]
        );
        await pool.query(
          "INSERT INTO public.distributions (token_hash, survey_version_id, eligibility_mode, university_policy_id) " +
            "VALUES ($1, $2, 'open', NULL), ($3, $4, 'university', $5)",
          [randomBytes(32), fixture.poll_version, randomBytes(32), fixture.assessment_version, policy]
        );
        const hostProof = randomBytes(32);
        const learnerProof = randomBytes(32);

        const { rows: [poll] } = await pool.query(
          "INSERT INTO public.live_sessions (quiz_version_id, host_id, mode, pin_hash, state, revision, question_position, question_revision) " +
            "VALUES ($1, $2, 'live_poll', $3, 'running', 3, 1, 3) RETURNING id",
          [fixture.poll_version, host, randomBytes(32)]
        );
        const guest = randomBytes(32);
        const key = randomUUID();
        await pool.query('INSERT INTO public.live_participants (session_id, token_hash) VALUES ($1, $2)', [poll.id, guest]);
        const ballot = (sql) => sql.query(
          "SELECT * FROM public.submit_live_room_answer($1, $2, 'rating', 3, 'useful', $3, false, true)",
          [poll.id, guest, key]
        );
        const { rows: [accepted] } = await ballot(pool);
        assert.equal(accepted.result, 'accepted');


        const app = await pool.connect();
        const pin = randomBytes(32);
        const access = (pinHash, roomId) => app.query(
          'SELECT * FROM public.access_live_assessment_attempt($1, $2, $3)',
          [learnerProof, pinHash, roomId]
        );
        try {
          await app.query('SET ROLE helpinsights_identity');
          for (const [user, proof] of [[host, hostProof], [learner, learnerProof]]) {
            const { rows } = await app.query(
              'SELECT public.issue_university_session($1, $2, $3) AS issued', [issuer, user, proof]
            );
            assert.deepEqual(rows, [{ issued: true }]);
          }
          await app.query('SET ROLE helpinsights_app');
          const { rows: [created] } = await app.query(
            'SELECT outcome, lobby FROM public.create_live_assessment($1, $2, $3, $4)',
            [hostProof, fixture.assessment, fixture.assessment_version, pin]
          );
          assert.equal(created.outcome, 'accepted');
          const room = created.lobby;
          assert.equal(room.mode, 'formal_assessment');
          const { rows: [admitted] } = await access(pin, null);
          assert.equal(admitted.outcome, 'accepted');
          assert.equal(admitted.room_id, room.id);
          assert.match(admitted.attempt_id, /^[a-f0-9-]{36}$/);

          const checks = [
            'SELECT * FROM public.live_sessions ORDER BY id',
            "SELECT to_jsonb(r) - ARRAY['answer_key', 'results_released_at'] AS room FROM public.live_assessment_rooms r ORDER BY session_id",
            'SELECT * FROM public.live_assessment_attempts ORDER BY id',
            'SELECT * FROM public.live_poll_votes ORDER BY idempotency_key',
          ];
          const persisted = () => Promise.all(checks.map(async (sql) => (await pool.query(sql)).rows));
          const before = await persisted();
          assert.deepEqual(before.map((rows) => rows.length), [2, 1, 1, 1]);

          const target = files.slice(0, 34);
          await migrate(pool, target);
          const applied = (await ledger()).rows;
          assert.equal(historical.length, 33);
          assert.deepEqual(applied.slice(0, 33), historical);
          assert.equal(applied.length, 34);
          assert.equal(applied[33].name, target[33].name);
          assert.equal(applied[33].checksum, target[33].checksum);
          await migrate(pool, target);
          assert.equal(await hasCurrentSchema(pool, target), true);
          assert.deepEqual((await ledger()).rows, applied);

          assert.deepEqual((await access(null, room.id)).rows, [admitted]);
          assert.deepEqual((await ballot(app)).rows, [{ ...accepted, result: 'replayed' }]);
          const { rows: [read] } = await app.query(
            "SELECT * FROM public.read_formal_assessment_snapshot($1, $2, 'learner')",
            [learnerProof, room.id]
          );
          assert.deepEqual(read, {
            outcome: 'accepted',
            snapshot: {
              id: room.id, mode: 'formal_assessment', state: 'lobby',
              revision: room.revision, resultsReleased: false
            }
          });
          const { rows } = await app.query(
            "SELECT public.command_formal_assessment($1, $2, $3, 'start') AS outcome",
            [hostProof, room.id, room.revision]
          );
          assert.deepEqual(rows, [{ outcome: 'conflict' }]);
          for (const relation of ['live_assessment_rooms', 'live_assessment_attempts', 'live_assessment_answers']) {
            await assert.rejects(app.query('SELECT * FROM public.' + relation), { code: '42501' });
          }

          assert.deepEqual(await persisted(), before);
          const settings = await pool.query('SELECT answer_key, results_released_at FROM public.live_assessment_rooms');
          assert.deepEqual(settings.rows, [{ answer_key: null, results_released_at: null }]);
          const answers = await pool.query('SELECT count(*)::integer AS count FROM public.live_assessment_answers');
          assert.deepEqual(answers.rows, [{ count: 0 }]);
        } finally {
          app.release(true);
        }
        console.log('Seeded 033 to 034 Formal runtime upgrade verified');
      } finally {
        await pool.end();
      }
      `,
      database,
      JSON.stringify(pollDefinition),
    );
    assert.match(result, /Seeded 033 to 034 Formal runtime upgrade verified/);
  } finally {
    postgres("dropdb", "-U", "helpinsights", database);
  }
});
