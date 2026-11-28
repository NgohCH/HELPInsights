import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { liveQuizFixture } from "../fixtures/live-quiz.ts";

const lockProbe = `
  import assert from 'node:assert/strict';
  import { createHash, randomBytes } from 'node:crypto';
  import { request } from 'node:http';
  import { setTimeout as delay } from 'node:timers/promises';
  import pg from 'pg';

  const [scenario, room, owner, revisionText, origin] = process.argv.slice(1);
  assert.ok(scenario === 'expiry' || scenario === 'revocation');
  const useHttp = scenario === 'expiry';
  for (const id of [room, owner]) assert.match(id, /^[a-f0-9-]{36}$/);
  const revision = Number(revisionText);
  assert.equal(revision, 2);
  const originUrl = new URL(origin);
  assert.equal(originUrl.hostname, '127.0.0.1');
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, statement_timeout: 12000 });
  const row = async (executor, query, values) => (await executor.query(query, values)).rows[0];
  const worker = await pool.connect();
  const blocker = await pool.connect();
  const issuer = 'http://oidc-simulator:3002';
  const subject = 'game-release-' + room;
  let pending;
  try {
    if (useHttp) {
      await pool.query('INSERT INTO public.institutional_principal_bindings (issuer,subject,user_id) VALUES ($1,$2,$3)', [issuer, subject, owner]);
    }
    async function issueProof() {
      const token = randomBytes(32).toString('base64url');
      const hash = createHash('sha256').update(token).digest();
      if (useHttp) {
        assert.equal((await row(pool, 'SELECT public.issue_university_session($1,$2,$3) AS issued', [issuer, subject, hash])).issued, true);
      } else {
        await pool.query(
          "INSERT INTO public.sessions (token_hash,user_id,expires_at) " +
            "VALUES ($1,$2,clock_timestamp()+interval '1 hour')", [hash, owner]
        );
      }
      return { token, hash };
    }
    const proof = await issueProof();
    const replacement = await issueProof();
    await worker.query('SET ROLE helpinsights_runtime');
    const { pid: workerPid } = await row(worker, 'SELECT pg_backend_pid() AS pid');
    const { pid: blockerPid } = await row(blocker, 'SELECT pg_backend_pid() AS pid');
    async function release({ token, hash }) {
      if (!useHttp) {
        return (await row(worker,
          'SELECT public.release_live_game_scores($1,$2,$3,true) AS result',
          [hash, room, revision]
        )).result;
      }
      return new Promise((resolve, reject) => {
        const body = JSON.stringify({ command: 'release_scores', expectedRevision: revisionText });
        const call = request('http://app:3000/api/v1/live-sessions/' + room + '/commands', {
          method: 'POST',
          headers: { Host: originUrl.host, Origin: origin, Cookie: '__Host-helpinsights-session=' + token,
            'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        }, (response) => {
          response.resume();
          response.once('end', () => resolve(response.statusCode));
          response.once('error', reject);
        });
        call.setTimeout(12000, () => call.destroy(new Error('Release request timed out')));
        call.once('error', reject);
        call.end(body);
      });
    }
    async function state() {
      return row(pool,
        'SELECT s.revision, r.scores_released_at FROM public.live_sessions s ' +
          'JOIN public.live_game_rules r ON r.session_id=s.id WHERE s.id=$1', [room]
      );
    }

    assert.deepEqual(await state(), { revision, scores_released_at: null });
    if (scenario === 'expiry') {
      const setup = await pool.query(
        "UPDATE public.sessions SET expires_at=clock_timestamp()+interval '3 seconds' WHERE token_hash=$1",
        [proof.hash]
      );
      assert.equal(setup.rowCount, 1);
    }
    await blocker.query('BEGIN');
    assert.equal((await blocker.query('SELECT id FROM public.live_sessions WHERE id=$1 FOR UPDATE', [room])).rowCount, 1);
    if (scenario === 'revocation') {
      const revoked = await blocker.query('UPDATE public.sessions SET revoked_at=clock_timestamp() WHERE token_hash=$1', [proof.hash]);
      assert.equal(revoked.rowCount, 1);
    }
    let settled = false;
    pending = release(proof).then(result => ({ result }), failure => ({ failure })).finally(() => { settled = true; });
    let observedActiveWait = false;
    const waitLimit = Date.now() + 8500;
    for (;;) {
      const observation = await row(pool,
        'SELECT expires_at > clock_timestamp() AND revoked_at IS NULL AS active, ' +
          (!useHttp
            ? '$2::integer = ANY(pg_blocking_pids($3::integer)) AS blocked '
            : "EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.usename='helpinsights_runtime' " +
                'AND a.datname=current_database() AND $2::integer = ANY(pg_blocking_pids(a.pid))) AS blocked ') +
          'FROM public.sessions WHERE token_hash=$1',
        useHttp ? [proof.hash, blockerPid] : [proof.hash, blockerPid, workerPid]
      );
      assert.equal(settled, false, 'the release must wait on the controlled PostgreSQL lock');
      if (observation.active && observation.blocked) observedActiveWait = true;
      if (scenario === 'revocation' && observation.blocked) {
        assert.equal(observedActiveWait, true);
        break;
      }
      if (!observation.active) {
        assert.equal(observedActiveWait, true, 'the exact proof was active when release reached the database lock');
        assert.equal(observation.blocked, true, 'the database lock was still held at session expiry');
        break;
      }
      assert.ok(Date.now() < waitLimit, 'the bounded session-proof race did not reach its lock');
      await delay(20);
    }
    await blocker.query(scenario === 'revocation' ? 'COMMIT' : 'ROLLBACK');
    const denied = await pending;
    if ('failure' in denied) throw denied.failure;
    assert.deepEqual({ response: denied.result, room: await state() }, {
      response: useHttp ? 403 : 'forbidden',
      room: { revision, scores_released_at: null },
    });

    assert.equal(await release(replacement), useHttp ? 200 : 'accepted');
    const accepted = await state();
    assert.equal(accepted.revision, revision + 1);
    assert.ok(accepted.scores_released_at instanceof Date);
    console.log('Game Show release rejected the stale proof and accepted a valid proof');
  } finally {
    try {
      await blocker.query('ROLLBACK');
      await pending;
      if (useHttp) await pool.query('DELETE FROM public.institutional_principal_bindings WHERE issuer=$1 AND subject=$2 AND user_id=$3', [issuer, subject, owner]);
    } finally {
      blocker.release();
      worker.release();
      await pool.end();
    }
  }
`;

for (const scenario of ["expiry", "revocation"] as const) {
  test(`Game Show release refuses an exact host proof after ${scenario} during a PostgreSQL lock wait`, async () => {
    const { api, stack, owner, ownerToken, quizVersionId, sql } =
      await liveQuizFixture(undefined, { Connection: "close" });
    const proofHash = createHash("sha256").update(ownerToken).digest("hex");
    const ownerId = sql(
      `SELECT user_id FROM public.sessions WHERE token_hash = decode('${proofHash}', 'hex')`,
    );
    const created = await api(
      "/live-sessions",
      "POST",
      {
        quizVersionId,
        mode: "game_show",
        scoring: { correctOptionCode: "useful", durationSeconds: 60 },
      },
      owner,
    );
    assert.equal(created.status, 201);
    const { id: room } = await created.json();
    const ended = await api(
      `/live-sessions/${room}/commands`,
      "POST",
      { command: "end", expectedRevision: "1" },
      owner,
    );
    assert.equal(ended.status, 200);
    const { revision } = await ended.json();
    const probe = stack.compose(
      "run",
      "--rm",
      "--no-deps",
      "--entrypoint",
      "node",
      "migrate",
      "--input-type=module",
      "-e",
      lockProbe,
      scenario,
      room,
      ownerId,
      String(revision),
      stack.baseUrl(),
    );
    assert.match(
      probe,
      /Game Show release rejected the stale proof and accepted a valid proof/,
    );
  });
}
