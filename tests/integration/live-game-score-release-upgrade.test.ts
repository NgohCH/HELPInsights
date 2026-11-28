import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { runningTestStack } from "../../scripts/test-docker.ts";
import { definition } from "../fixtures/survey.ts";

test("migration 039 preserves a seeded Game Show and seals scores until authorized release", () => {
  const { compose } = runningTestStack();
  const database =
    "helpinsights_score_upgrade_" + randomBytes(6).toString("hex");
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
      assert.match(database, /^helpinsights_score_upgrade_[a-f0-9]{12}$/);
      const url = new URL(process.env.DATABASE_URL);
      url.pathname = '/' + database;
      const pool = new pg.Pool({ connectionString: url.href });
      try {
        const files = await loadMigrations();
        const baseline = files.slice(0, 38);
        const target = files.slice(0, 39);
        assert.equal(baseline.at(-1)?.name, '038-live-game-show-multiple-questions.sql');
        assert.equal(target.at(-1)?.name, '039-live-game-score-release.sql');
        // Exact normalized source ledger from the verified 03616e48 Git tree.
        const checksums = baseline.map(({ name, checksum }) => name + ' ' + checksum).join('\\n');
        assert.equal(createHash('sha256').update(checksums).digest('hex'),
          '7709e82e6e75864c5b7a31882ec3db4ac8100a02db4f9095a38e9ca513cc8dac');
        const ledger = async () => (await pool.query(
          'SELECT name, checksum, applied_at FROM public.schema_migrations ORDER BY name'
        )).rows;
        await migrate(pool, baseline);
        const priorLedger = await ledger();
        assert.equal(priorLedger.length, 38);

        const hostProof = randomBytes(32);
        const guestProof = randomBytes(32);
        const otherProof = randomBytes(32);
        const pinProof = randomBytes(32);
        const key = randomUUID();
        const otherKey = randomUUID();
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
          const { rows: [otherJoined] } = await app.query(
            'SELECT * FROM public.join_live_room($1, $2, true)', [pinProof, otherProof]
          );
          assert.equal(otherJoined.id, room);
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
          async function answer(proof = guestProof, option = 'useful', retry = key) {
            const { rows: [receipt] } = await app.query(
              "SELECT * FROM public.submit_live_room_answer($1, $2, 'rating', 3, $3, $4, true)",
              [room, proof, option, retry]
            );
            return receipt;
          }
          const accepted = await answer();
          assert.equal(accepted.result, 'accepted');
          assert.equal(accepted.questionId, 'rating');
          assert.ok(accepted.acceptedAt instanceof Date);
          const otherAccepted = await answer(otherProof, 'not_useful', otherKey);
          assert.equal(otherAccepted.result, 'accepted');
          assert.equal(await command(3, 'end'), 'accepted');
          const hostBefore = await snapshot(hostProof, true);
          const guestBefore = await snapshot(guestProof, false);
          assert.equal(hostBefore.state, 'ended');
          assert.equal(hostBefore.revision, 4);
          assert.equal(hostBefore.question.open, false);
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
                   ORDER BY points DESC
          \`, [room])).rows;
          const ruleBefore = await rule();
          const attemptsBefore = await attempts();
          assert.equal(ruleBefore.length, 1);
          assert.equal(ruleBefore[0].seconds, 120);
          assert.equal(ruleBefore[0].rule_version, 'accuracy_v1');
          assert.equal(attemptsBefore.length, 2);
          assert.deepEqual(attemptsBefore.map(({ points }) => points), [1000, 0]);
          assert.equal(attemptsBefore[0].rule_version, 'accuracy_v1');
          assert.equal(attemptsBefore[0].quiz_version_id, fixture.quiz_version_id);

          await migrate(pool, target);
          const upgradedLedger = await ledger();
          assert.deepEqual(upgradedLedger.slice(0, 38), priorLedger);
          assert.equal(upgradedLedger.length, 39);
          assert.equal(upgradedLedger[38].name, target[38].name);
          assert.equal(upgradedLedger[38].checksum, target[38].checksum);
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
          const marker = async () => (await pool.query(
            'SELECT scores_released_at::text FROM public.live_game_rules WHERE session_id = $1', [room]
          )).rows[0].scores_released_at;
          const release = async (proof, revision, enabled = true) => (await app.query(
            'SELECT public.release_live_game_scores($1,$2,$3,$4) AS result',
            [proof, room, revision, enabled]
          )).rows[0];
          const readScore = async (proof, enabled = true) => (await app.query(
            'SELECT * FROM public.read_live_game_score($1,$2,$3)', [room, proof, enabled]
          )).rows[0];
          assert.equal(await marker(), null);
          assert.deepEqual(await readScore(guestProof), { result: 'unreleased', points: null });
          assert.deepEqual(await readScore(guestProof, false), { result: 'forbidden', points: null });
          assert.deepEqual(await release(hostProof, 4, false), { result: 'forbidden' });
          assert.deepEqual(await release(guestProof, 4), { result: 'forbidden' });
          assert.equal(await marker(), null);
          await assert.rejects(app.query(
            'UPDATE public.live_game_rules SET scores_released_at = clock_timestamp() WHERE session_id = $1', [room]
          ), { code: '42501' });

          const identity = await pool.connect();
          try {
            await identity.query('SET ROLE helpinsights_identity');
            for (const relation of ['live_game_rules', 'live_game_attempts']) {
              await assert.rejects(identity.query('SELECT * FROM public.' + relation), { code: '42501' });
            }
            await assert.rejects(identity.query(
              'SELECT * FROM public.read_live_game_score($1,$2,true)', [room, guestProof]
            ), { code: '42501' });
            await assert.rejects(identity.query(
              'SELECT public.release_live_game_scores($1,$2,4,true)', [hostProof, room]
            ), { code: '42501' });
          } finally {
            identity.release(true);
          }

          assert.deepEqual(await release(hostProof, 4), { result: 'accepted' });
          const released = await marker();
          assert.match(released, /^\\d{4}-\\d\\d-\\d\\d /);
          assert.deepEqual(await release(hostProof, 4), { result: 'conflict' });
          assert.equal(await marker(), released);
          assert.deepEqual(await snapshot(hostProof, true), { ...hostBefore, revision: 5, scoresReleased: true });
          assert.deepEqual(await snapshot(guestProof, false), { ...guestBefore, revision: 5 });
          assert.deepEqual(await readScore(guestProof), { result: 'released', points: 1000 });
          assert.deepEqual(await readScore(otherProof), { result: 'released', points: 0 });
          assert.deepEqual(await readScore(hostProof), { result: 'forbidden', points: null });
          assert.deepEqual(await readScore(randomBytes(32)), { result: 'forbidden', points: null });
          assert.deepEqual(await readScore(otherProof, false), { result: 'forbidden', points: null });
          assert.deepEqual(await answer(), { ...accepted, result: 'replayed' });
          assert.deepEqual(await answer(otherProof, 'not_useful', otherKey), { ...otherAccepted, result: 'replayed' });
          assert.deepEqual(await rule(), ruleBefore);
          assert.deepEqual(await attempts(), attemptsBefore);
        } finally {
          await app.query('RESET ROLE').finally(() => app.release());
        }
        console.log('Seeded Game Show privacy and scores preserved through 039');
      } finally {
        await pool.end();
      }
      `,
      database,
      JSON.stringify(definition),
    );
    assert.match(
      result,
      /Seeded Game Show privacy and scores preserved through 039/,
    );
  } finally {
    postgres("dropdb", "-U", "helpinsights", database);
  }
});
