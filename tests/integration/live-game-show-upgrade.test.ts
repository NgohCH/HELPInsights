import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { runningTestStack } from "../../scripts/test-docker.ts";
import { definition } from "../fixtures/survey.ts";

test("migration 038 preserves an active legacy Game Show's clock, receipt and private score", () => {
  const { compose } = runningTestStack();
  const database =
    "helpinsights_game_upgrade_" + randomBytes(6).toString("hex");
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
      assert.match(database, /^helpinsights_game_upgrade_[a-f0-9]{12}$/);
      const url = new URL(process.env.DATABASE_URL);
      url.pathname = '/' + database;
      const pool = new pg.Pool({ connectionString: url.href });
      try {
        const files = await loadMigrations();
        const baseline = files.slice(0, 37);
        const target = files.slice(0, 38);
        assert.equal(baseline.at(-1)?.name, '037-synthetic-first-admin.sql');
        assert.equal(target.at(-1)?.name, '038-live-game-show-multiple-questions.sql');
        const checksums = baseline.map(({ name, checksum }) => name + ' ' + checksum).join('\\n');
        assert.equal(createHash('sha256').update(checksums).digest('hex'),
          'f5f0064ab70d2d18deb36b8b43e01c77f760ee503a2ef8b56caa7564a92c114d');
        const ledger = async () => (await pool.query(
          'SELECT name, checksum, applied_at FROM public.schema_migrations ORDER BY name'
        )).rows;
        await migrate(pool, baseline);
        const priorLedger = await ledger();
        assert.equal(priorLedger.length, 37);

        const hostProof = randomBytes(32);
        const guestProof = randomBytes(32);
        const pinProof = randomBytes(32);
        const key = randomUUID();
        const { rows: [fixture] } = await pool.query(\`
          WITH org AS (
            INSERT INTO public.organisations (name) VALUES ('Synthetic Game Show upgrade') RETURNING id
          ), workspace AS (
            INSERT INTO public.workspaces (organisation_id, name)
            SELECT id, 'Game workspace' FROM org RETURNING id
          ), retention AS (
            INSERT INTO public.retention_policies (workspace_id, days_after_close)
            SELECT id, 90 FROM workspace RETURNING id, workspace_id
          ), survey AS (
            INSERT INTO public.surveys (workspace_id, retention_policy_id, title, privacy_mode, status)
            SELECT workspace_id, id, 'Legacy Game Show', 'anonymous', 'published' FROM retention RETURNING id
          ), version AS (
            INSERT INTO public.survey_versions (survey_id, version, definition, hash)
            SELECT id, 1, $1::jsonb, repeat('0', 64) FROM survey RETURNING id
          ), distribution AS (
            INSERT INTO public.distributions (token_hash, survey_version_id, eligibility_mode)
            SELECT $2, id, 'open' FROM version
          ), host AS (
            INSERT INTO public.users (display_name) VALUES ('Synthetic legacy presenter') RETURNING id
          ), membership AS (
            INSERT INTO public.workspace_memberships (workspace_id, user_id, role)
            SELECT workspace.id, host.id, 'owner' FROM workspace CROSS JOIN host
          ), session AS (
            INSERT INTO public.sessions (token_hash, user_id, expires_at)
            SELECT $3, id, clock_timestamp() + interval '1 hour' FROM host
          )
          INSERT INTO public.live_sessions (quiz_version_id, host_id, mode, pin_hash)
          SELECT version.id, host.id, 'game_show', $4 FROM version CROSS JOIN host
          RETURNING id, quiz_version_id
        \`, [definition, randomBytes(32), hostProof, pinProof]);

        const room = fixture.id;
        const app = await pool.connect();
        try {
          await app.query('SET ROLE helpinsights_runtime');
          const { rows: [configured] } = await app.query(
            "SELECT public.configure_live_game($1, $2, 'useful', 120) AS accepted", [room, hostProof]
          );
          assert.equal(configured.accepted, true);
          const { rows: [joined] } = await app.query(
            'SELECT * FROM public.join_live_room($1, $2, true)', [pinProof, guestProof]
          );
          assert.equal(joined.id, room);
          assert.equal(joined.mode, 'game_show');
          async function command(revision, name) {
            const { rows: [row] } = await app.query(
              'SELECT public.command_live_room($1, $2, $3, $4, true) AS result',
              [hostProof, room, revision, name]
            );
            return row.result;
          }
          assert.equal(await command(1, 'start'), 'accepted');
          assert.equal(await command(2, 'next_question'), 'accepted');
          async function snapshot(proof, host) {
            const { rows: [row] } = await app.query(
              'SELECT public.read_live_room_snapshot($1, $2, $3, true) AS snapshot', [room, proof, host]
            );
            return row.snapshot;
          }
          async function answer() {
            const { rows: [receipt] } = await app.query(
              "SELECT * FROM public.submit_live_room_answer($1, $2, 'rating', 3, 'useful', $3, true)",
              [room, guestProof, key]
            );
            return receipt;
          }
          const accepted = await answer();
          assert.equal(accepted.result, 'accepted');
          assert.equal(accepted.questionId, 'rating');
          assert.ok(accepted.acceptedAt instanceof Date);
          const hostBefore = await snapshot(hostProof, true);
          const guestBefore = await snapshot(guestProof, false);
          assert.equal(hostBefore.state, 'running');
          assert.equal(hostBefore.question.open, true);
          assert.equal(guestBefore.question.closesAt, hostBefore.question.closesAt);
          assert.equal(guestBefore.hasVoted, true);
          assert.doesNotMatch(JSON.stringify([hostBefore, guestBefore]), /"(?:correctOptionCode|scoring|results|points|yourScore)":/);

          const rule = async () => (await pool.query(\`
            SELECT correct_option_code, duration_seconds, opened_at::text, deadline_at::text, rule_version, quiz_version_id,
                   extract(epoch FROM (deadline_at - opened_at))::integer AS seconds
            FROM public.live_game_rules WHERE session_id = $1
          \`, [room])).rows;
          const attempts = async () => (await pool.query(\`
            SELECT participant_id, question_id, opened_revision, option_code, idempotency_key, accepted_at::text,
                   points, rule_version, quiz_version_id FROM public.live_game_attempts WHERE session_id = $1
          \`, [room])).rows;
          const ruleBefore = await rule();
          const attemptsBefore = await attempts();
          assert.equal(ruleBefore.length, 1);
          assert.equal(ruleBefore[0].seconds, 120);
          assert.equal(ruleBefore[0].rule_version, 'accuracy_v1');
          assert.equal(attemptsBefore.length, 1);
          assert.equal(attemptsBefore[0].points, 1000);
          assert.equal(attemptsBefore[0].rule_version, 'accuracy_v1');
          assert.equal(attemptsBefore[0].quiz_version_id, fixture.quiz_version_id);

          await migrate(pool, target);
          const upgradedLedger = await ledger();
          assert.deepEqual(upgradedLedger.slice(0, 37), priorLedger);
          assert.equal(upgradedLedger.length, 38);
          assert.equal(upgradedLedger[37].name, target[37].name);
          assert.equal(upgradedLedger[37].checksum, target[37].checksum);
          await migrate(pool, target);
          assert.equal(await hasCurrentSchema(pool, target), true);
          assert.deepEqual(await ledger(), upgradedLedger);
          assert.deepEqual(await snapshot(hostProof, true), hostBefore);
          assert.deepEqual(await snapshot(guestProof, false), guestBefore);
          assert.equal(await snapshot(randomBytes(32), false), null);
          assert.deepEqual(await answer(), { ...accepted, result: 'replayed' });
          assert.deepEqual(await rule(), ruleBefore);
          assert.deepEqual(await attempts(), attemptsBefore);

          for (const relation of ['live_game_rules', 'live_game_attempts']) {
            await assert.rejects(app.query('SELECT * FROM public.' + relation), { code: '42501' });
          }
          await assert.rejects(app.query(
            'SELECT public.read_existing_live_room_snapshot($1, $2, true, true)', [room, hostProof]
          ), { code: '42501' });
          const { rows: [identityAcl] } = await pool.query(\`
            SELECT has_table_privilege('helpinsights_identity', 'public.live_game_rules', 'SELECT') AS rules,
              has_table_privilege('helpinsights_identity', 'public.live_game_attempts', 'SELECT') AS attempts,
              has_function_privilege('helpinsights_identity', 'public.configure_live_game_questions(uuid,bytea,jsonb)', 'EXECUTE') AS setup
          \`);
          assert.deepEqual(identityAcl, { rules: false, attempts: false, setup: false });
          assert.equal(await command(3, 'end'), 'accepted');
          assert.deepEqual(await answer(), { ...accepted, result: 'replayed' });
          assert.deepEqual(await rule(), ruleBefore);
          assert.deepEqual(await attempts(), attemptsBefore);
        } finally {
          await app.query('RESET ROLE').finally(() => app.release());
        }
        console.log('Legacy Game Show deadline, receipt and score preserved through 038');
      } finally {
        await pool.end();
      }
      `,
      database,
      JSON.stringify(definition),
    );
    assert.match(
      result,
      /Legacy Game Show deadline, receipt and score preserved through 038/,
    );
  } finally {
    postgres("dropdb", "-U", "helpinsights", database);
  }
});
