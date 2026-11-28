import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { runningTestStack } from "../../scripts/test-docker.ts";

test("relay migrations preserve earlier approvals, fence competing leases and retain delivery data across 032 to 033", () => {
  const { compose } = runningTestStack();
  const database =
    "helpinsights_case_delivery_" + randomBytes(6).toString("hex");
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
      assert.match(database, /^helpinsights_case_delivery_[a-f0-9]{12}$/);
      const url = new URL(process.env.DATABASE_URL);
      url.pathname = '/' + database;
      const pool = new pg.Pool({ connectionString: url.href });
      const migrations = await loadMigrations();
      const baseline = migrations.slice(0, 30);
      const ledger = () => pool.query('SELECT name, checksum FROM public.schema_migrations ORDER BY name');
      const single = async (executor, sql, values) => (await executor.query(sql, values)).rows[0];

      async function role(name, operation) {
        const client = await pool.connect();
        try {
          await client.query('SET ROLE ' + name);
          return await operation(client);
        } finally {
          client.release(true);
        }
      }

      try {
        assert.equal(baseline.at(-1).name, '030-formal-assessment-admission.sql');
        assert.equal(migrations[30]?.name, '031-synthetic-case-delivery.sql');
        await migrate(pool, baseline);
        const previous = (await ledger()).rows;
        const actor = (await single(pool, "INSERT INTO public.users (display_name) VALUES ('Synthetic reviewer') RETURNING id")).id;
        const org = (await single(pool, "INSERT INTO public.organisations (name) VALUES ('Synthetic delivery org') RETURNING id")).id;
        const workspace = (await single(pool, "INSERT INTO public.workspaces (organisation_id, name) VALUES ($1, 'Synthetic delivery workspace') RETURNING id", [org])).id;
        const retention = (await single(pool, "INSERT INTO public.retention_policies (workspace_id, days_after_close) VALUES ($1, 90) RETURNING id", [workspace])).id;
        const survey = (await single(pool, "INSERT INTO public.surveys (workspace_id, retention_policy_id, title, privacy_mode, status) VALUES ($1, $2, 'Synthetic delivery', 'anonymous', 'published') RETURNING id", [workspace, retention])).id;
        const version = (await single(pool, "INSERT INTO public.survey_versions (survey_id, version, definition, hash) VALUES ($1, 1, '{}', repeat('0',64)) RETURNING id", [survey])).id;
        const basis = (await single(pool, "INSERT INTO public.case_handoff_basis (workspace_id, survey_version_id, kind, approved_at, expires_at) VALUES ($1,$2,'synthetic_fixture',now()-interval '1 minute',now()+interval '1 hour') RETURNING id", [workspace, version])).id;
        await pool.query("INSERT INTO public.workspace_memberships (workspace_id,user_id,role) VALUES ($1,$2,'viewer')", [workspace,actor]);
        await pool.query("INSERT INTO public.case_handoff_reviewers (workspace_id,user_id) VALUES ($1,$2)", [workspace,actor]);
        const queuedKey = randomUUID();
        const queue = (key, activate) => role('helpinsights_app', async (app) => {
          await app.query('BEGIN');
          await app.query("SELECT set_config('helpinsights.actor_id',$1,true),set_config('helpinsights.synthetic_ticketing_relay',$2,true)", [actor,activate ? 'on' : 'off']);
          const approved = await single(app, "SELECT * FROM public.queue_synthetic_case_handoff($1,$2,$3,$4,'campus_facilities','normal',true)", [survey,version,basis,key]);
          await app.query('COMMIT');
          assert.equal(approved.outcome,'queued');
          return approved.receipt;
        });

        const historical = await queue(queuedKey, false);
        const deliveryBaseline = migrations.slice(0,31);
        await migrate(pool, deliveryBaseline);
        await migrate(pool, deliveryBaseline);
        assert.equal(await hasCurrentSchema(pool, deliveryBaseline), true);
        assert.deepEqual((await ledger()).rows.slice(0, 30), previous);
        assert.equal((await ledger()).rows[30].checksum, migrations[30].checksum);
        assert.deepEqual(await queue(queuedKey, true), historical);
        await queue(randomUUID(), false);
        assert.equal((await single(pool,'SELECT count(*)::int AS count FROM public.synthetic_case_deliveries')).count, 0);
        const pending = await queue(randomUUID(), true);
        assert.equal((await single(pool,'SELECT count(*)::int AS count FROM public.synthetic_case_deliveries')).count, 1);

        const tokens = [randomUUID(), randomUUID()];
        const claim = (token) => role('helpinsights_ticket_relay', (relay) =>
          single(relay,'SELECT public.claim_synthetic_case_delivery($1) AS event',[token]));
        const leases = await Promise.all(tokens.map(claim));
        const slot = leases.findIndex(({ event }) => event);
        assert.notEqual(slot,-1);
        assert.equal(leases.filter(({ event }) => event !== null).length,1);
        assert.deepEqual(leases[slot].event, {
          eventId: pending.eventId,
          category: 'campus_facilities',
          priority: 'normal',
          sanitisedSummary: 'Review a campus facilities concern identified in the synthetic exercise.',
        });
        const current = tokens[slot];
        const stale = tokens[1-slot];
        const ticket = randomUUID();
        const begin = (token) => role('helpinsights_ticket_relay', (relay) =>
          single(relay,'SELECT public.begin_synthetic_case_send($1,$2) AS accepted',[pending.eventId, token]));
        const finish = (token,id,status,revision) => role('helpinsights_ticket_relay', (relay) =>
          relay.query("SELECT public.finish_synthetic_case_delivery($1,$2,'observed',$3,$4,$5)",[pending.eventId,token,id,status,revision]));
        assert.equal((await begin(stale)).accepted,false);
        assert.equal((await begin(current)).accepted,true);
        await finish(stale,randomUUID(),'closed',4);
        assert.equal((await single(pool,'SELECT state FROM public.synthetic_case_deliveries')).state,'queued');
        await finish(current,ticket,'resolved',3);
        await pool.query('UPDATE public.synthetic_case_deliveries SET next_attempt_at = clock_timestamp()');
        const second = randomUUID();
        assert.equal((await claim(second)).event.ticketId,ticket);
        await finish(second,ticket,'open',1);
        const final = await single(pool,'SELECT state,ticket_id,ticket_status,status_revision FROM public.synthetic_case_deliveries');
        assert.deepEqual(final,{ state:'delivered',ticket_id:ticket,ticket_status:'resolved',status_revision:3 });
        await role('helpinsights_ticket_relay', async (relay) => {
          await assert.rejects(relay.query('SELECT category FROM public.case_handoff_events'),{code:'42501'});
          await assert.rejects(relay.query('SELECT answers FROM public.responses'),{code:'42501'});
        });
        assert.equal(migrations[31]?.name,'032-formal-admission-expiry.sql');
        assert.equal(migrations[32]?.name,'033-synthetic-case-delivery-clock.sql');
        await migrate(pool,migrations.slice(0,32));
        const beforeClock = (await ledger()).rows;
        const approvalBefore = (await pool.query('SELECT * FROM public.case_handoff_events ORDER BY event_id')).rows;
        const deliveryBefore = (await pool.query('SELECT * FROM public.synthetic_case_deliveries ORDER BY event_id')).rows;
        await migrate(pool,migrations);
        await migrate(pool,migrations);
        assert.equal(await hasCurrentSchema(pool,migrations),true);
        assert.deepEqual((await ledger()).rows.slice(0,32),beforeClock);
        assert.equal((await ledger()).rows[32].checksum,migrations[32].checksum);
        assert.deepEqual((await pool.query('SELECT * FROM public.case_handoff_events ORDER BY event_id')).rows,approvalBefore);
        assert.deepEqual((await pool.query('SELECT * FROM public.synthetic_case_deliveries ORDER BY event_id')).rows,deliveryBefore);
        assert.equal((await begin(stale)).accepted,false);
        await finish(stale,randomUUID(),'closed',4);
        assert.deepEqual((await pool.query('SELECT * FROM public.synthetic_case_deliveries ORDER BY event_id')).rows,deliveryBefore);
        console.log('Migration 033 preserved seeded approval and delivery rows across the 032 upgrade');
      } finally {
        await pool.end();
      }
      `,
      database,
    );
    assert.match(
      result,
      /Migration 033 preserved seeded approval and delivery rows across the 032 upgrade/,
    );
  } finally {
    postgres("dropdb", "-U", "helpinsights", database);
  }
});
