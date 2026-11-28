import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { runningTestStack } from "../../scripts/test-docker.ts";
import { pollDefinition } from "../fixtures/live-poll.ts";

type Scenario = "upgrade" | "grant" | "pin" | "session";

function checkSeededAdmission(scenario: Scenario = "upgrade") {
  const { compose } = runningTestStack();
  const database = "helpinsights_formal_" + randomBytes(6).toString("hex");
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
      import { setTimeout as delay } from 'node:timers/promises';
      import pg from 'pg';
      import { hasCurrentSchema, loadMigrations, migrate } from './packages/database/migrate.ts';
      const [database, definition, scenario] = process.argv.slice(1);
      assert.match(database, /^helpinsights_formal_[a-f0-9]{12}$/);
      const url = new URL(process.env.DATABASE_URL);
      url.pathname = '/' + database;
      const pool = new pg.Pool({ connectionString: url.href });
      try {
        const files = await loadMigrations();
        const baseline = files.slice(0, 29);
        assert.equal(baseline.at(-1).name, '029-worker-recovery-notices.sql');
        assert.equal(files[29]?.name, '030-formal-assessment-admission.sql');
        const checksumLedger = baseline.map(({ name, checksum }) => name + ' ' + checksum).join('\\n');
        // Historical normalized migration checksums from the exact 029 source tree.
        assert.equal(createHash('sha256').update(checksumLedger).digest('hex'),
          '00b860f5b139c3922df0f82aa3bb2b0f3b0a1237abbe69c0d2398d017da03166');
        await migrate(pool, baseline);
        const ledger = () => pool.query('SELECT name, checksum FROM public.schema_migrations ORDER BY name');
        const historical = (await ledger()).rows;

        const { rows: [fixture] } = await pool.query(\`
          WITH org AS (
            INSERT INTO public.organisations (name) VALUES ('Synthetic assessment upgrade') RETURNING id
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
        const otherLearner = randomUUID();
        const policy = randomUUID();
        const laterPolicy = randomUUID();
        const issuer = 'https://synthetic-university.invalid';
        await pool.query(
          "INSERT INTO public.users (id, display_name) VALUES ($1, 'Synthetic host'), ($2, 'Synthetic learner'), ($3, 'Other learner')",
          [host, learner, otherLearner]
        );
        await pool.query(
          "INSERT INTO public.workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
          [fixture.workspace_id, host]
        );
        await pool.query(
          'INSERT INTO public.institutional_principal_bindings (issuer, subject, user_id) ' +
            'SELECT $1, user_id::text, user_id FROM unnest($2::uuid[]) AS users(user_id)',
          [issuer, [host, learner, otherLearner]]
        );
        await pool.query(
          "INSERT INTO public.university_eligibility_policies (id, workspace_id, code, version, approved_at) VALUES " +
            "($1, $3, 'formal-assessment-upgrade', 1, now()), ($2, $3, 'formal-assessment-upgrade', 2, now())",
          [policy, laterPolicy, fixture.workspace_id]
        );
        await pool.query(
          "INSERT INTO public.university_eligibility_grants (policy_id, user_id, expires_at) " +
            "VALUES ($1, $2, now() + interval '1 hour'), ($3, $4, now() + interval '1 hour')",
          [policy, learner, laterPolicy, otherLearner]
        );
        await pool.query(
          "INSERT INTO public.distributions (token_hash, survey_version_id, eligibility_mode, university_policy_id) " +
            "VALUES ($1, $2, 'open', NULL), ($3, $4, 'university', $5)",
          [randomBytes(32), fixture.poll_version, randomBytes(32), fixture.assessment_version, policy]
        );
        const hostProof = randomBytes(32);
        const learnerProof = randomBytes(32);
        const otherProof = randomBytes(32);
        const legacyHostProof = randomBytes(32);
        await pool.query(
          "INSERT INTO public.sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')",
          [host, legacyHostProof]
        );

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

        const checks = [
          'SELECT * FROM public.university_eligibility_policies ORDER BY id',
          'SELECT * FROM public.university_eligibility_grants ORDER BY policy_id, user_id',
          'SELECT * FROM public.live_sessions ORDER BY id',
          'SELECT * FROM public.live_poll_votes ORDER BY idempotency_key',
        ];
        const preserved = async () => Promise.all(checks.map(async (sql) => (await pool.query(sql)).rows));
        const before = await preserved();
        const target = files.slice(0, scenario === 'upgrade' ? 30 : 32);
        await migrate(pool, target);
        await migrate(pool, target);
        assert.equal(await hasCurrentSchema(pool, target), true);
        assert.deepEqual((await ledger()).rows.slice(0, 29), historical);
        assert.deepEqual(await preserved(), before);

        const app = await pool.connect();
        try {
          await app.query('SET ROLE helpinsights_identity');
          for (const [user, proof] of [[host, hostProof], [learner, learnerProof], [otherLearner, otherProof]]) {
            const { rows } = await app.query('SELECT public.issue_university_session($1, $2, $3) AS issued', [issuer, user, proof]);
            assert.deepEqual(rows, [{ issued: true }]);
          }
          await app.query('SET ROLE helpinsights_app');
          assert.deepEqual((await app.query('SELECT current_user AS role')).rows, [{ role: 'helpinsights_app' }]);
          assert.deepEqual((await ballot(app)).rows, [{ ...accepted, result: 'replayed' }]);
          for (const statement of [
            'SELECT * FROM public.live_assessment_rooms',
            'SELECT * FROM public.live_assessment_attempts',
            'SELECT public.lock_live_assessment_actor($1)',
          ]) {
            await assert.rejects(app.query(statement, statement.endsWith('($1)') ? [hostProof] : []), { code: '42501' });
          }

          const pin = randomBytes(32);
          const create = async (proof, roomPin = pin) => (await app.query(
            'SELECT outcome, lobby FROM public.create_live_assessment($1, $2, $3, $4)',
            [proof, fixture.assessment, fixture.assessment_version, roomPin]
          )).rows[0];
          assert.equal((await create(legacyHostProof)).outcome, 'unauthorised');
          assert.equal((await create(learnerProof)).outcome, 'forbidden');
          const room = await create(hostProof);
          assert.equal(room.outcome, 'accepted');
          assert.equal(room.lobby.mode, 'formal_assessment');
          assert.equal(room.lobby.quizVersionId, fixture.assessment_version);

          const access = async (proof, suppliedPin, roomId = null) => (await app.query(
            'SELECT * FROM public.access_live_assessment_attempt($1, $2, $3)',
            [proof, suppliedPin, roomId]
          )).rows[0];
          const refused = (outcome) => ({ outcome, room_id: null, attempt_id: null });
          assert.deepEqual(await access(legacyHostProof, pin), refused('unauthorised'));
          assert.deepEqual(await access(otherProof, pin), refused('forbidden'));
          const admitted = await access(learnerProof, pin);
          assert.equal(admitted.outcome, 'accepted');
          assert.equal(admitted.room_id, room.lobby.id);
          assert.match(admitted.attempt_id, /^[a-f0-9-]{36}$/);
          assert.deepEqual(await access(learnerProof, null, room.lobby.id), admitted);
          assert.deepEqual(await access(otherProof, null, room.lobby.id), refused('forbidden'));

          const { rows: attempts } = await pool.query(
            'SELECT a.id, a.user_id, r.university_policy_id FROM public.live_assessment_attempts a ' +
              'JOIN public.live_assessment_rooms r ON r.session_id = a.session_id'
          );
          assert.deepEqual(attempts, [{ id: admitted.attempt_id, user_id: learner, university_policy_id: policy }]);

          if (scenario !== 'upgrade') {
            const expiringPin = randomBytes(32);
            const expiringRoom = await create(hostProof, expiringPin);
            assert.equal(expiringRoom.outcome, 'accepted');
            const { rows: [{ pid: admissionPid }] } = await app.query('SELECT pg_backend_pid() AS pid');
            const blocker = await pool.connect();
            try {
              const { rows: [{ pid: blockerPid }] } = await blocker.query('SELECT pg_backend_pid() AS pid');
              const roomId = expiringRoom.lobby.id;
              const previousAttempt = randomUUID();
              const expiring = {
                grant: {
                  relation: 'public.university_eligibility_grants',
                  column: 'expires_at',
                  condition: 'policy_id = $1 AND user_id = $2',
                  parameters: [policy, learner],
                },
                pin: {
                  relation: 'public.live_sessions',
                  column: 'pin_expires_at',
                  condition: 'id = $1',
                  parameters: [roomId],
                },
                session: {
                  relation: 'public.sessions',
                  column: 'expires_at',
                  condition: 'token_hash = $1',
                  parameters: [learnerProof],
                },
              }[scenario];
              await blocker.query(
                'UPDATE ' + expiring.relation + ' SET ' + expiring.column +
                  " = clock_timestamp() + interval '4 seconds' WHERE " + expiring.condition,
                expiring.parameters
              );
              await blocker.query('BEGIN');
              if (scenario === 'grant') {
                // Hold an exclusive row lock without changing the grant tuple.
                await blocker.query(
                  'SELECT 1 FROM ' + expiring.relation + ' WHERE ' + expiring.condition + ' FOR UPDATE',
                  expiring.parameters
                );
              } else {
                // Hold the unique key without changing the grant, PIN or session.
                await blocker.query(
                  'INSERT INTO public.live_assessment_attempts (id, session_id, user_id) VALUES ($1, $2, $3)',
                  [previousAttempt, roomId, learner]
                );
              }
              const pending = access(learnerProof, expiringPin).then(
                (result) => ({ result }),
                (failure) => ({ failure })
              );
              try {
                const deadline = Date.now() + 10_000;
                let observedActiveWait = false;
                for (;;) {
                  const blockerParameter = '$' + (expiring.parameters.length + 1);
                  const admissionParameter = '$' + (expiring.parameters.length + 2);
                  const { rows: [state] } = await pool.query(
                    'SELECT ' + blockerParameter + '::integer = ANY(pg_blocking_pids(' +
                      admissionParameter + '::integer)) AS blocked, ' +
                      expiring.column + ' > clock_timestamp() AS still_active ' +
                      'FROM ' + expiring.relation + ' WHERE ' + expiring.condition,
                    [...expiring.parameters, blockerPid, admissionPid]
                  );
                  if (!state.still_active) {
                    assert.equal(observedActiveWait, true, 'admission was blocked before ' + scenario + ' expiry');
                    assert.equal(state.blocked, true, scenario + ' expired before the blocker released');
                    break;
                  }
                  if (state.blocked) observedActiveWait = true;
                  assert.ok(Date.now() < deadline, 'database clock did not reach the configured ' + scenario + ' expiry');
                  await delay(20);
                }
              } finally {
                await blocker.query(scenario === 'session' ? 'COMMIT' : 'ROLLBACK');
              }
              const settled = await pending;
              if ('failure' in settled) throw settled.failure;
              const { result } = settled;
              const { rows } = await pool.query(
                'SELECT id FROM public.live_assessment_attempts WHERE session_id = $1',
                [roomId]
              );
              assert.deepEqual({ result, attempts: rows }, {
                result: refused(scenario === 'session' ? 'unauthorised' : 'forbidden'),
                attempts: scenario === 'session' ? [{ id: previousAttempt }] : [],
              });
            } finally {
              blocker.release();
            }
          }
        } finally {
          try {
            await app.query('RESET ROLE');
          } finally {
            app.release();
          }
        }
        console.log('Seeded 029 to 030 upgrade and Formal authority verified');
      } finally {
        await pool.end();
      }
      `,
      database,
      JSON.stringify(pollDefinition),
      scenario,
    );
    assert.match(
      result,
      /Seeded 029 to 030 upgrade and Formal authority verified/,
    );
  } finally {
    postgres("dropdb", "-U", "helpinsights", database);
  }
}

test("migration 030 preserves poll receipts and enforces signed admission against existing University policies", () => {
  checkSeededAdmission();
});

test("Formal admission denies a previously active grant that expires during a row lock wait", () => {
  checkSeededAdmission("grant");
});

test("Formal admission rolls back its new attempt when the PIN expires during a unique insert wait", () => {
  checkSeededAdmission("pin");
});

test("Formal admission denies an expired session after waiting on the same attempt and preserves the committed row", () => {
  checkSeededAdmission("session");
});
