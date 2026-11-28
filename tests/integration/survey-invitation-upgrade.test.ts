import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { runningTestStack } from "../../scripts/test-docker.ts";
import { definition } from "../fixtures/survey.ts";

const seededUpgrade = `
  import assert from 'node:assert/strict';
  import { createHash, randomBytes } from 'node:crypto';
  import pg from 'pg';
  import { hasCurrentSchema, loadMigrations, migrate } from './packages/database/migrate.ts';

  const [database, definition] = process.argv.slice(1);
  assert.match(database, /^helpinsights_invite_upgrade_[a-f0-9]{12}$/);
  const url = new URL(process.env.DATABASE_URL);
  url.pathname = '/' + database;
  const pool = new pg.Pool({ connectionString: url.href });
  const row = async (client, statement, args) => (await client.query(statement, args)).rows[0];
  try {
    const migrations = await loadMigrations();
    const baseline = migrations.slice(0, 34);
    assert.equal(baseline.at(-1)?.name, '034-live-formal-assessment-runtime.sql');
    assert.equal(migrations[34]?.name, '035-survey-invitations.sql');
    const ledger = baseline.map(({ name, checksum }) => name + ' ' + checksum).join('\\n');
    // Normalized text ledger independently read from the abbe0aa Git tree.
    assert.equal(createHash('sha256').update(ledger).digest('hex'),
      '011fe70c9e9d80298a32639ebe98722044a865a4646bc2954e8264c4a20cb479');
    await migrate(pool, baseline);
    const migrationLedger = () => pool.query('SELECT name, checksum, applied_at FROM public.schema_migrations ORDER BY name');
    const previous = (await migrationLedger()).rows;
    const fixture = await row(pool, \`
      WITH org AS (
        INSERT INTO public.organisations(name) VALUES ('Synthetic invitation upgrade') RETURNING id
      ), workspace AS (
        INSERT INTO public.workspaces(organisation_id,name)
        SELECT id,'Synthetic upgrade workspace' FROM org RETURNING id
      ), retention AS (
        INSERT INTO public.retention_policies(workspace_id,days_after_close)
        SELECT id,90 FROM workspace RETURNING id, workspace_id
      ), survey AS (
        INSERT INTO public.surveys(workspace_id,retention_policy_id,title,privacy_mode,status)
        SELECT workspace_id,id,'Legacy open publication','anonymous','published' FROM retention RETURNING id
      )
      INSERT INTO public.survey_versions(survey_id,version,definition,hash)
      SELECT id,1,$1::jsonb,repeat('a',64) FROM survey RETURNING id, survey_id
    \`, [definition]);
    const openHash = randomBytes(32);
    await pool.query('INSERT INTO public.distributions(token_hash,survey_version_id) VALUES ($1,$2)', [openHash, fixture.id]);
    const retryHash = randomBytes(32);
    const bodyHash = randomBytes(32);
    const answers = JSON.stringify([{ questionId: 'rating', value: 'useful' }]);
    const call = 'SELECT outcome,receipt_id,accepted_at FROM public.accept_response($1,$2,$3,$4,$5,false)';
    const original = await row(pool, call, [openHash, fixture.id, retryHash, bodyHash, answers]);
    assert.equal(original.outcome, 'accepted');

    const upgraded = migrations.slice(0, 35);
    await migrate(pool, upgraded);
    await migrate(pool, upgraded);
    assert.equal(await hasCurrentSchema(pool, upgraded), true);
    const after = (await migrationLedger()).rows;
    assert.deepEqual(after.slice(0, 34), previous);
    assert.equal(after[34].checksum, upgraded[34].checksum);

    const next = await row(pool,
      "INSERT INTO public.survey_versions(survey_id,version,definition,hash) VALUES ($1,2,$2::jsonb,repeat('b',64)) RETURNING id",
      [fixture.survey_id, definition]);
    const internalHash = randomBytes(32);
    await pool.query("INSERT INTO public.distributions(token_hash,survey_version_id,eligibility_mode) VALUES ($1,$2,'invitation')",
      [internalHash,next.id]);

    const runtime = await pool.connect();
    try {
      await runtime.query('SET ROLE helpinsights_runtime');
      const old = await row(runtime, 'SELECT id, definition, eligibility_mode FROM public.resolve_collection_distribution($1)', [openHash]);
      assert.deepEqual(old, { id: fixture.id, definition: JSON.parse(definition), eligibility_mode: 'open' });
      const replay = await row(runtime, call, [openHash, fixture.id, retryHash, bodyHash, answers]);
      assert.deepEqual(replay, { ...original, outcome: 'retry' });
      assert.equal((await runtime.query('SELECT * FROM public.resolve_collection_distribution($1)', [internalHash])).rowCount, 0);
      assert.equal((await row(runtime, call, [internalHash, next.id, randomBytes(32), bodyHash, answers])).outcome, 'closed');
      assert.equal((await row(runtime, 'SELECT * FROM public.issue_survey_invitation($1,$2,$3)',
        [fixture.survey_id,next.id,randomBytes(32)])).outcome,'unavailable');
      assert.equal((await runtime.query('SELECT * FROM public.survey_invitation_publications($1)', [fixture.survey_id])).rowCount,0);
      await assert.rejects(runtime.query('SELECT * FROM public.survey_invitations'), { code: '42501' });
      await assert.rejects(runtime.query('SELECT * FROM public.resolve_distribution($1)', [openHash]), { code: '42501' });
      await assert.rejects(runtime.query(
        'SELECT * FROM public.accept_response_internal($1,$2,$3,$4,$5)',
        [openHash,fixture.id,retryHash,bodyHash,answers]), { code: '42501' });
    } finally {
      runtime.release(true);
    }
    assert.equal((await row(pool, 'SELECT count(*)::int AS count FROM public.responses')).count, 1);
    assert.equal(after[34].checksum, '83eba12c7cde0d095047a8b64bda32e0eb11c85ff0e6182fc4d70c73760d7693');
    assert.equal(migrations[35]?.name,'036-invitation-replay-bound-proof.sql');
    const consumedInvite = randomBytes(32);
    const outstandingInvite = randomBytes(32);
    await pool.query(
      "INSERT INTO public.survey_invitations(token_hash,survey_version_id,expires_at) VALUES($1,$3,clock_timestamp()+interval '10 minutes'),($2,$3,clock_timestamp()+interval '10 minutes')",
      [consumedInvite,outstandingInvite,next.id],
    );
    const legacyRetry = randomBytes(32);
    const oldInvitation = await row(pool,
      'SELECT outcome,receipt_id FROM public.accept_survey_invitation($1,$2,$3,$4,$5)',
      [consumedInvite,next.id,legacyRetry,bodyHash,answers]);
    assert.equal(oldInvitation.outcome,'accepted');

    const boundUpgrade = migrations.slice(0,36);
    await migrate(pool,boundUpgrade);
    await migrate(pool,boundUpgrade);
    assert.equal(await hasCurrentSchema(pool,boundUpgrade),true);
    const finalLedger = (await migrationLedger()).rows;
    assert.deepEqual(finalLedger.slice(0,35),after);
    assert.equal(finalLedger[35].checksum,boundUpgrade[35].checksum);
    const upgradedRuntime = await pool.connect();
    try {
      await upgradedRuntime.query('SET ROLE helpinsights_runtime');
      await assert.rejects(upgradedRuntime.query(
        'SELECT * FROM public.resolve_survey_invitation($1,$2)',[consumedInvite,legacyRetry]), {code:'42883'});
      await assert.rejects(upgradedRuntime.query(
        'SELECT * FROM public.accept_survey_invitation($1,$2,$3,$4,$5)',
        [consumedInvite,next.id,legacyRetry,bodyHash,answers]), {code:'42883'});

      const proof = randomBytes(32);
      assert.equal((await upgradedRuntime.query('SELECT * FROM public.resolve_bound_survey_invitation($1,$2)',
        [consumedInvite,proof])).rowCount,0);
      const boundCall = 'SELECT outcome,receipt_id FROM public.accept_bound_survey_invitation($1,$2,$3,$4,$5,$6)';
      assert.deepEqual(await row(upgradedRuntime,boundCall,
        [consumedInvite,next.id,legacyRetry,bodyHash,answers,proof]),{outcome:'closed',receipt_id:null});
      assert.equal((await upgradedRuntime.query('SELECT * FROM public.resolve_bound_survey_invitation($1,$2)',
        [outstandingInvite,null])).rowCount,1);
      const newRetry = randomBytes(32);
      const accepted = await row(upgradedRuntime,boundCall,
        [outstandingInvite,next.id,newRetry,bodyHash,answers,proof]);
      assert.equal(accepted.outcome,'accepted');
      assert.deepEqual(await row(upgradedRuntime,boundCall,
        [outstandingInvite,next.id,newRetry,bodyHash,answers,proof]),{...accepted,outcome:'retry'});
    } finally {
      upgradedRuntime.release(true);
    }
    const previousResponse = await row(pool,
      'SELECT id,answers FROM public.responses WHERE id=$1 AND survey_version_id=$2',[oldInvitation.receipt_id,next.id]);
    assert.deepEqual(previousResponse,{id:oldInvitation.receipt_id,answers:JSON.parse(answers)});
    assert.deepEqual(await row(pool,
      'SELECT consumed,replay_verifier FROM public.survey_invitations WHERE token_hash=$1',[consumedInvite]),
      {consumed:true,replay_verifier:null});
    console.log('Verified seeded invitation migration, prior receipts and legacy route isolation');
  } finally {
    await pool.end();
  }
`;

test("migrations 035 and 036 preserve earlier receipts and retire unbound invitation replay", () => {
  const { compose } = runningTestStack();
  const database =
    "helpinsights_invite_upgrade_" + randomBytes(6).toString("hex");
  const postgres = (...args: string[]) =>
    compose("exec", "-T", "postgres", ...args);
  postgres("createdb", "-U", "helpinsights", database);
  try {
    const evidence = compose(
      "run",
      "--rm",
      "--no-deps",
      "--entrypoint",
      "node",
      "migrate",
      "--input-type=module",
      "-e",
      seededUpgrade,
      database,
      JSON.stringify(definition),
    );
    assert.match(evidence, /Verified seeded invitation migration/);
  } finally {
    postgres("dropdb", "-U", "helpinsights", database);
  }
});
