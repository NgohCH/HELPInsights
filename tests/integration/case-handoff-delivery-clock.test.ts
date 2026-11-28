import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { caseFixture, pauseTicketingRelay } from "../fixtures/case-handoff.ts";

const contentionProbe = `
  import assert from 'node:assert/strict';
  import { randomUUID } from 'node:crypto';
  import { setTimeout as delay } from 'node:timers/promises';
  import pg from 'pg';

  const [race, eventId, basisId] = process.argv.slice(1);
  assert.match(eventId, /^[0-9a-f-]{36}$/);
  assert.match(basisId, /^[0-9a-f-]{36}$/);
  assert.ok(race === 'basis' || race === 'lease');
  const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 2000,
    statement_timeout: 15000,
  });
  const row = async (executor, sql, values) =>
    (await executor.query(sql, values)).rows[0];
  const worker = await pool.connect();
  const blocker = await pool.connect();
  let pending;
  try {
    await worker.query('SET ROLE helpinsights_ticket_relay');
    const workerPid = (await row(worker, 'SELECT pg_backend_pid() AS pid')).pid;
    const blockerPid = (await row(blocker, 'SELECT pg_backend_pid() AS pid')).pid;
    const lease = randomUUID();
    const ticket = randomUUID();
    let deadline;
    if (race === 'basis') {
      await pool.query(
        "UPDATE public.synthetic_case_deliveries SET lease_token=$2, lease_until=clock_timestamp()+interval '20 seconds' WHERE event_id=$1",
        [eventId,lease],
      );
      deadline = (await row(pool,
        "UPDATE public.case_handoff_basis SET expires_at=clock_timestamp()+interval '4 seconds' WHERE id=$1 RETURNING expires_at::text AS deadline",
        [basisId],
      )).deadline;
    } else {
      deadline = (await row(pool,
        "UPDATE public.synthetic_case_deliveries SET lease_token=$2, lease_until=clock_timestamp()+interval '4 seconds' WHERE event_id=$1 RETURNING lease_until::text AS deadline",
        [eventId,lease],
      )).deadline;
    }
    await blocker.query('BEGIN');
    const held = race === 'basis'
      ? await blocker.query('SELECT id FROM public.case_handoff_basis WHERE id=$1 FOR UPDATE',[basisId])
      : await blocker.query('SELECT event_id FROM public.synthetic_case_deliveries WHERE event_id=$1 FOR UPDATE',[eventId]);
    assert.equal(held.rowCount,1);

    let returned = false;
    const action = race === 'basis'
      ? worker.query('SELECT public.begin_synthetic_case_send($1,$2) AS allowed',[eventId,lease])
      : worker.query("SELECT public.finish_synthetic_case_delivery($1,$2,'observed',$3,'closed',4)",[eventId,lease,ticket]);
    pending = action.then(result => ({ result }), failure => ({ failure })).finally(() => { returned = true; });
    const observation = () => row(pool,
      'SELECT $1::int=ANY(pg_blocking_pids($2::int)) AS blocked, ' +
      'clock_timestamp() >= $3::timestamptz AS expired',
      [blockerPid,workerPid,deadline],
    );
    for (;;) {
      const current = await observation();
      assert.equal(returned,false,'relay function returned before entering the controlled row lock');
      assert.equal(current.expired,false,'relay function reached the row lock after the deadline');
      if (current.blocked) break;
      await delay(25);
    }
    for (;;) {
      const current = await observation();
      assert.equal(returned,false,'relay function returned while the unchanged row lock was held');
      assert.equal(current.blocked,true,'the controlled lock stopped blocking unexpectedly');
      if (current.expired) break;
      await delay(25);
    }
    await blocker.query('ROLLBACK');
    const completed = await pending;
    if (completed.failure) throw completed.failure;
    const delivery = await row(pool,
      'SELECT state,sends_started,ticket_id,lease_until > clock_timestamp() AS lease_active ' +
      'FROM public.synthetic_case_deliveries WHERE event_id=$1',
      [eventId],
    );
    if (race === 'basis') {
      assert.deepEqual(
        { allowed: completed.result.rows[0].allowed, state: delivery.state, sends: delivery.sends_started, ticket: delivery.ticket_id },
        { allowed: false, state: 'cancelled', sends: 0, ticket: null },
        'expired basis must not authorize a send after the lock wait',
      );
    } else {
      assert.deepEqual(
        { state: delivery.state, ticket: delivery.ticket_id, sends: delivery.sends_started, leaseActive: delivery.lease_active },
        { state: 'queued', ticket: null, sends: 0, leaseActive: false },
        'expired lease must not finalize after the lock wait',
      );
    }
    console.log('Relay clock authority verified after a controlled PostgreSQL row lock');
  } finally {
    await blocker.query('ROLLBACK').catch(() => {});
    if (pending) await pending;
    blocker.release(true);
    worker.release(true);
    await pool.end();
  }
`;

for (const scenario of [
  {
    race: "basis",
    name: "a basis that expires during an unchanged row lock cannot authorize ticket delivery",
  },
  {
    race: "lease",
    name: "a lease that expires during an unchanged row lock cannot finalize ticket delivery",
  },
]) {
  test(scenario.name, { timeout: 45_000 }, async () => {
    const fixture = caseFixture();
    const resume = pauseTicketingRelay(fixture.stack);
    try {
      const approved = await fetch(fixture.stack.baseUrl() + fixture.path, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + fixture.token,
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
          Connection: "close",
        },
        body: JSON.stringify(fixture.approval),
      });
      assert.equal(approved.status, 202);
      const { eventId } = await approved.json();
      const result = fixture.stack.compose(
        "run",
        "--rm",
        "--no-deps",
        "--entrypoint",
        "node",
        "migrate",
        "--input-type=module",
        "-e",
        contentionProbe,
        scenario.race,
        eventId,
        fixture.basisRef,
      );
      assert.match(result, /Relay clock authority verified/);
    } finally {
      resume();
    }
  });
}
