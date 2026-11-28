import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import { liveQuizFixture } from "../fixtures/live-quiz.ts";

const syntheticGame = {
  schemaVersion: "1",
  title: "Fictional campus orientation quiz",
  pages: [
    {
      id: "orientation",
      questions: [
        {
          id: "sign",
          code: "orientation_sign",
          type: "single_choice",
          title: "Which symbol marks the fictional help desk?",
          required: true,
          options: [
            { code: "compass", label: "Compass" },
            { code: "clock", label: "Clock" },
          ],
        },
      ],
    },
  ],
};

const lockProbe = `
  import assert from 'node:assert/strict';
  import { randomBytes } from 'node:crypto';
  import { setTimeout as delay } from 'node:timers/promises';
  import pg from 'pg';

  const [scenario, room, owner, revisionText, expiryHash] = process.argv.slice(1);
  assert.ok(scenario === 'expiry' || scenario === 'revocation');
  const useHttp = scenario === 'expiry';
  for (const id of [room, owner]) assert.match(id, /^[a-f0-9-]{36}$/);
  const revision = Number(revisionText);
  assert.equal(revision, 2);
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, statement_timeout: 12000 });
  const row = async (executor, query, values) => (await executor.query(query, values)).rows[0];
  const worker = await pool.connect();
  const blocker = await pool.connect();
  let pending;
  try {
    async function issueProof() {
      const hash = randomBytes(32);
      await pool.query(
        "INSERT INTO public.sessions (token_hash,user_id,expires_at) " +
          "VALUES ($1,$2,clock_timestamp()+interval '1 hour')", [hash, owner]
      );
      return hash;
    }
    if (useHttp) assert.match(expiryHash, /^[a-f0-9]{64}$/);
    const proof = useHttp ? Buffer.from(expiryHash, 'hex') : await issueProof();
    await worker.query('SET ROLE helpinsights_runtime');
    const { pid: workerPid } = await row(worker, 'SELECT pg_backend_pid() AS pid');
    const { pid: blockerPid } = await row(blocker, 'SELECT pg_backend_pid() AS pid');
    async function release(hash) {
      return (await row(worker,
        'SELECT public.release_live_game_scores($1,$2,$3,true) AS result', [hash, room, revision]
      )).result;
    }
    async function state() {
      return row(pool,
        'SELECT s.revision, r.scores_released_at FROM public.live_sessions s ' +
          'JOIN public.live_game_rules r ON r.session_id=s.id WHERE s.id=$1', [room]
      );
    }

    assert.deepEqual(await state(), { revision, scores_released_at: null });
    await blocker.query('BEGIN');
    assert.equal((await blocker.query('SELECT id FROM public.live_sessions WHERE id=$1 FOR UPDATE', [room])).rowCount, 1);
    if (useHttp) {
      const setup = await pool.query(
        "UPDATE public.sessions SET expires_at=clock_timestamp()+interval '1100 milliseconds' WHERE token_hash=$1", [proof]
      );
      assert.equal(setup.rowCount, 1);
      console.log('Game Show release room lock ready');
    }
    let settled = false;
    if (scenario === 'revocation') {
      const revoked = await blocker.query('UPDATE public.sessions SET revoked_at=clock_timestamp() WHERE token_hash=$1', [proof]);
      assert.equal(revoked.rowCount, 1);
      pending = release(proof).then(result => ({ result }), failure => ({ failure })).finally(() => { settled = true; });
    }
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
        useHttp ? [proof, blockerPid] : [proof, blockerPid, workerPid]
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
    if (useHttp) {
      console.log('Game Show HTTP release waited through the PostgreSQL proof deadline');
    } else {
      const denied = await pending;
      if ('failure' in denied) throw denied.failure;
      assert.deepEqual({ response: denied.result, room: await state() }, {
        response: 'forbidden',
        room: { revision, scores_released_at: null },
      });

      assert.equal(await release(await issueProof()), 'accepted');
      const accepted = await state();
      assert.equal(accepted.revision, revision + 1);
      assert.ok(accepted.scores_released_at instanceof Date);
      console.log('Game Show release rejected the stale proof and accepted a valid proof');
    }
  } finally {
    try {
      await blocker.query('ROLLBACK');
      await pending;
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
      await liveQuizFixture(syntheticGame, { Connection: "close" });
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
        scoring: { correctOptionCode: "compass", durationSeconds: 60 },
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
    const probeArgs = [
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
    ];
    if (scenario === "revocation") {
      assert.match(
        stack.compose(...probeArgs),
        /Game Show release rejected the stale proof and accepted a valid proof/,
      );
      return;
    }

    const issuer = "http://oidc-simulator:3002";
    const subject = "game-release-" + room;
    sql(
      `INSERT INTO public.institutional_principal_bindings (issuer, subject, user_id) VALUES ('${issuer}', '${subject}', '${ownerId}')`,
    );
    try {
      const issue = () => {
        const token = randomBytes(32).toString("base64url");
        const hash = createHash("sha256").update(token).digest("hex");
        assert.equal(
          sql(
            `SELECT public.issue_university_session('${issuer}', '${subject}', decode('${hash}', 'hex'))`,
          ),
          "t",
        );
        return { hash, cookie: "__Host-helpinsights-session=" + token };
      };
      const proof = issue();
      const replacement = issue();
      const signedIn = await api(
        "/browser-session",
        "GET",
        undefined,
        undefined,
        { Cookie: proof.cookie },
      );
      assert.equal(
        signedIn.status,
        200,
        "the exact synthetic browser session is active on the published listener",
      );
      assert.equal((await signedIn.json()).kind, "university");

      const origin = stack.baseUrl();
      const release = async (cookie: string) => {
        const response = await fetch(
          origin + `/api/v1/live-sessions/${room}/commands`,
          {
            method: "POST",
            headers: {
              Origin: origin,
              Cookie: cookie,
              "Content-Type": "application/json",
              Connection: "close",
            },
            body: JSON.stringify({
              command: "release_scores",
              expectedRevision: String(revision),
            }),
            signal: AbortSignal.timeout(12000),
          },
        );
        const { code } = await response.json();
        return {
          status: response.status,
          code: typeof code === "string" ? code : undefined,
        };
      };

      let pending:
        | Promise<
            | { status: number; code: string | undefined }
            | { transportFailed: true }
          >
        | undefined;
      const child = spawn(
        "docker",
        [
          "--context",
          process.env.HELPINSIGHTS_TEST_CONTEXT!,
          "compose",
          "-f",
          "compose.yaml",
          "-f",
          "compose.test.yaml",
          "-p",
          process.env.HELPINSIGHTS_TEST_PROJECT!,
          ...probeArgs,
          proof.hash,
        ],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      let output = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        output += chunk;
        if (!pending && output.includes("Game Show release room lock ready")) {
          pending = release(proof.cookie).catch(
            () => ({ transportFailed: true }) as const,
          );
        }
      });
      const exit = await new Promise<number | null>((resolve, reject) => {
        const timeout = setTimeout(() => {
          child.kill();
          reject(new Error("Game Show room lock probe did not exit"));
        }, 22000);
        child.once("error", (failure) => {
          clearTimeout(timeout);
          reject(failure);
        });
        child.once("close", (code) => {
          clearTimeout(timeout);
          resolve(code);
        });
      });
      const outcome = await pending;
      assert.equal(
        exit,
        0,
        "PostgreSQL proof deadline probe failed; loopback result " +
          JSON.stringify(outcome),
      );
      assert.match(
        output,
        /Game Show HTTP release waited through the PostgreSQL proof deadline/,
      );
      assert.deepEqual(outcome, { status: 403, code: "FORBIDDEN" });
      const state = () =>
        sql(`SELECT s.revision, r.scores_released_at IS NULL
        FROM public.live_sessions s JOIN public.live_game_rules r ON r.session_id=s.id WHERE s.id='${room}'`);
      assert.equal(state(), "2|t");
      assert.equal((await release(replacement.cookie)).status, 200);
      assert.equal(state(), "3|f");
    } finally {
      sql(
        `DELETE FROM public.institutional_principal_bindings WHERE issuer='${issuer}' AND subject='${subject}' AND user_id='${ownerId}'`,
      );
    }
  });
}
