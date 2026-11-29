import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { definition, surveyFixture } from "../fixtures/survey.ts";

async function invitationFixture() {
  const fixture = surveyFixture();
  const api = fixture.stack.baseUrl() + "/api/v1";
  const headers = {
    Authorization: "Bearer " + fixture.ownerToken,
    "Content-Type": "application/json",
    Connection: "close",
  };

  async function publish(
    eligibilityMode: "open" | "invitation" = "invitation",
  ) {
    const created = await fetch(api + "/surveys", {
      method: "POST",
      headers,
      body: JSON.stringify({
        workspaceId: fixture.workspace,
        retentionPolicyId: fixture.retentionPolicy,
        title: definition.title,
        privacyMode: "anonymous",
      }),
    });
    assert.equal(created.status, 201);
    const { id } = (await created.json()) as { id: string };
    assert.match(id, /^[a-f0-9-]{36}$/);
    const endpoint = api + "/surveys/" + id;
    const saved = await fetch(endpoint + "/draft", {
      method: "PUT",
      headers: { ...headers, "If-Match": created.headers.get("etag")! },
      body: JSON.stringify(definition),
    });
    assert.equal(saved.status, 200);
    const publication = await fetch(endpoint + "/publish", {
      method: "POST",
      headers,
      body: JSON.stringify({ eligibilityMode }),
    });
    assert.equal(publication.status, 201, await publication.clone().text());
    const version = (await publication.json()) as {
      id: string;
      publicToken?: string;
    };
    assert.match(version.id, /^[a-f0-9-]{36}$/);
    const issue = () =>
      fetch(endpoint + "/invitations", {
        method: "POST",
        headers,
        body: JSON.stringify({ surveyVersionId: version.id }),
      });
    return { id, version, issue };
  }

  return { ...fixture, api, publish };
}

async function invitationToken(reply: Response) {
  assert.equal(reply.status, 201);
  const { path } = (await reply.json()) as { path: string };
  assert.match(path, /^\/invite#[A-Za-z0-9_-]{43}$/);
  return path.slice("/invite#".length);
}

const validAnswers = [{ questionId: "rating", value: "useful" }];
const tokenDigest = (token: string) =>
  createHash("sha256").update(token).digest("hex");

const contentionProbe = `
  import assert from 'node:assert/strict';
  import {randomBytes} from 'node:crypto';
  import {setTimeout as delay} from 'node:timers/promises';
  import pg from 'pg';

  const [version, invitationHash, race, responseAnswers] = process.argv.slice(1);
  assert.match(version, /^[0-9a-f-]{36}$/);
  assert.match(invitationHash, /^[0-9a-f]{64}$/);
  assert.ok(race === 'invitation' || race === 'unique');
  const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3000, statement_timeout: 14000,
  });
  const row = async (client, query, parameters) => (await client.query(query, parameters)).rows[0];
  const runtime = await pool.connect();
  const blocker = await pool.connect();
  let completion;
  try {
    await runtime.query('SET ROLE helpinsights_runtime');
    const runtimePid = (await row(runtime,'SELECT pg_backend_pid() AS pid')).pid;
    const blockerPid = (await row(blocker,'SELECT pg_backend_pid() AS pid')).pid;
    const key = randomBytes(32);
    const payload = randomBytes(32);
    const hash = Buffer.from(invitationHash,'hex');
    const deadline = (await row(pool,
      "UPDATE public.survey_invitations SET expires_at=clock_timestamp()+interval '4 seconds' WHERE token_hash=$1 RETURNING expires_at::text AS deadline",
      [hash])).deadline;
    await blocker.query('BEGIN');
    if (race === 'invitation') {
      const lock = await blocker.query('SELECT token_hash FROM public.survey_invitations WHERE token_hash=$1 FOR UPDATE',[hash]);
      assert.equal(lock.rowCount,1);
    } else {
      await blocker.query(
        'INSERT INTO public.responses(survey_version_id,retry_key_hash,payload_hash,answers) VALUES($1,$2,$3,$4)',
        [version,key,payload,responseAnswers]);
    }
    let settled = false;
    completion = runtime.query(
      'SELECT outcome,receipt_id FROM public.accept_bound_survey_invitation($1,$2,$3,$4,$5,$6)',
      [hash,version,key,payload,responseAnswers,randomBytes(32)],
    ).then(result => ({ result }), error => ({ error })).finally(() => { settled = true; });
    async function observe() {
      return row(pool,
        'SELECT $1::integer=ANY(pg_blocking_pids($2::integer)) AS blocked, clock_timestamp() >= $3::timestamptz AS expired',
        [blockerPid,runtimePid,deadline]);
    }
    for (;;) {
      const before = await observe();
      assert.equal(settled,false,'admission finished before reaching the controlled lock');
      assert.equal(before.expired,false,'controlled lock was not observed before expiry');
      if (before.blocked) break;
      await delay(25);
    }
    for (;;) {
      const after = await observe();
      assert.equal(settled,false,'admission finished while blocker held the lock');
      assert.equal(after.blocked,true,'admission ceased waiting before release');
      if (after.expired) break;
      await delay(25);
    }
    await blocker.query('ROLLBACK');
    const resolved = await completion;
    if (resolved.error) throw resolved.error;
    assert.deepEqual(resolved.result.rows,[{ outcome:'closed',receipt_id:null }]);
    assert.deepEqual(await row(pool,
      'SELECT consumed, (SELECT count(*)::int FROM public.responses WHERE survey_version_id=$2) AS responses FROM public.survey_invitations WHERE token_hash=$1',
      [hash,version]), {consumed:false,responses:0});
    console.log('Verified invitation expiry after observed PostgreSQL lock: ' + race);
  } finally {
    await blocker.query('ROLLBACK').catch(() => {});
    if (completion) await completion;
    blocker.release(true);
    runtime.release(true);
    await pool.end();
  }
`;

test(
  "invitation admission rechecks expiry after an invitation row or retry-key lock",
  { timeout: 75_000 },
  async () => {
    const fixture = await invitationFixture();
    const publication = await fixture.publish();
    for (const race of ["invitation", "unique"]) {
      const token = await invitationToken(await publication.issue());
      const output = fixture.stack.compose(
        "run",
        "--rm",
        "--no-deps",
        "--entrypoint",
        "node",
        "migrate",
        "--input-type=module",
        "-e",
        contentionProbe,
        publication.version.id,
        tokenDigest(token),
        race,
        JSON.stringify(validAnswers),
      );
      assert.match(
        output,
        new RegExp(
          "Verified invitation expiry after observed PostgreSQL lock: " + race,
        ),
      );
    }
  },
);

test("a failed consumption update rolls back the response and permits exact retry", async () => {
  const fixture = await invitationFixture();
  const publication = await fixture.publish();
  const version = publication.version.id;
  const token = await invitationToken(await publication.issue());
  const key = randomUUID();
  const body = JSON.stringify({
    surveyVersionId: version,
    answers: validAnswers,
  });
  const submit = () =>
    fetch(fixture.api + "/public/invitation/responses", {
      method: "POST",
      headers: {
        "X-Survey-Invitation": token,
        "Idempotency-Key": key,
        "Content-Type": "application/json",
        Connection: "close",
      },
      body,
    });
  const durableState = () =>
    fixture.sql(`
    SELECT consumed::text || ':' ||
      (SELECT count(*) FROM public.responses WHERE survey_version_id = '${version}')::text
    FROM public.survey_invitations
    WHERE token_hash = decode('${tokenDigest(token)}', 'hex')
  `);
  fixture.sql(`
    ALTER TABLE public.survey_invitations ADD CONSTRAINT invitation_fixture_consume_failure
    CHECK (survey_version_id <> '${version}' OR NOT consumed) NOT VALID
  `);
  try {
    const failed = await submit();
    assert.equal(failed.status, 503);
    assert.match(await failed.text(), /Request temporarily unavailable/);
    assert.equal(durableState(), "false:0");
    const logs = fixture.stack.compose("logs", "--no-color", "app");
    for (const secret of [token, tokenDigest(token), key, body])
      assert.ok(
        !logs.includes(secret),
        "app log must omit guest credential or payload",
      );
  } finally {
    fixture.sql(
      "ALTER TABLE public.survey_invitations DROP CONSTRAINT invitation_fixture_consume_failure",
    );
  }
  const accepted = await submit();
  assert.equal(accepted.status, 201);
  const receipt = await accepted.json();
  const replay = await submit();
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), receipt);
  assert.equal(durableState(), "true:1");
});

test("a spent invitation cannot replay another invitation's receipt within the same publication", async () => {
  const fixture = await invitationFixture();
  const publication = await fixture.publish();
  const first = await invitationToken(await publication.issue());
  const second = await invitationToken(await publication.issue());
  const firstKey = randomUUID();
  const secondKey = randomUUID();
  const submit = (token: string, key: string) =>
    fetch(fixture.api + "/public/invitation/responses", {
      method: "POST",
      headers: {
        "X-Survey-Invitation": token,
        "Idempotency-Key": key,
        "Content-Type": "application/json",
        Connection: "close",
      },
      body: JSON.stringify({
        surveyVersionId: publication.version.id,
        answers: validAnswers,
      }),
    });

  const one = await submit(first, firstKey);
  assert.equal(one.status, 201);
  const firstReceipt = await one.json();
  assert.equal((await submit(second, firstKey)).status, 409);
  const two = await submit(second, secondKey);
  assert.equal(two.status, 201);
  const secondReceipt = await two.json();
  assert.notEqual(secondReceipt.receiptId, firstReceipt.receiptId);
  assert.equal((await submit(second, firstKey)).status, 404);
  assert.equal((await submit(first, secondKey)).status, 404);
  const replayOne = await submit(first, firstKey);
  assert.equal(replayOne.status, 200);
  assert.deepEqual(await replayOne.json(), firstReceipt);
  const replayTwo = await submit(second, secondKey);
  assert.equal(replayTwo.status, 200);
  assert.deepEqual(await replayTwo.json(), secondReceipt);
});

test("per-publication and workspace mint limits hold under contention and roll over by the database clock", async () => {
  const fixture = await invitationFixture();
  const first = await fixture.publish();
  const concurrent = await Promise.all(Array.from({ length: 21 }, first.issue));
  assert.equal(concurrent.filter((reply) => reply.status === 201).length, 20);
  const rejected = concurrent.filter((reply) => reply.status === 429);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].headers.get("retry-after"), "3600");

  const expiring = await invitationToken(
    concurrent.find((reply) => reply.status === 201)!,
  );
  fixture.sql(`
    UPDATE public.survey_invitations SET expires_at = clock_timestamp() - interval '46 minutes'
    WHERE token_hash = decode('${tokenDigest(expiring)}', 'hex')
  `);
  assert.equal(
    (
      await fetch(fixture.api + "/public/invitation", {
        headers: { "X-Survey-Invitation": expiring },
      })
    ).status,
    404,
  );
  assert.equal((await first.issue()).status, 201);
  assert.equal((await first.issue()).status, 429);
  assert.equal(
    fixture.sql(`
    SELECT count(*) FROM public.survey_invitations
    WHERE token_hash = decode('${tokenDigest(expiring)}', 'hex')
  `),
    "0",
  );

  const versionIds: string[] = [];
  for (let index = 0; index < 4; index++)
    versionIds.push((await fixture.publish()).version.id);
  const history = versionIds
    .map((id, index) => `('${id}'::uuid, ${index === 3 ? 19 : 20})`)
    .join(", ");
  fixture.sql(`
    INSERT INTO public.survey_invitations (token_hash, survey_version_id, expires_at)
    SELECT decode(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'),
      history.version_id, clock_timestamp() + interval '14 minutes'
    FROM (VALUES ${history}) history(version_id, number_of_links)
    CROSS JOIN LATERAL generate_series(1,history.number_of_links)
  `);
  const left = await fixture.publish();
  const right = await fixture.publish();
  const acrossPublications = await Promise.all([left.issue(), right.issue()]);
  assert.deepEqual(
    acrossPublications.map(({ status }) => status).sort(),
    [201, 429],
  );
  assert.equal(
    acrossPublications
      .find(({ status }) => status === 429)
      ?.headers.get("retry-after"),
    "3600",
  );
  assert.equal(
    fixture.sql(`
    SELECT count(*) FROM public.survey_invitations i
    JOIN public.survey_versions v ON v.id = i.survey_version_id
    JOIN public.surveys s ON s.id = v.survey_id
    WHERE s.workspace_id = '${fixture.workspace}'
  `),
    "100",
  );
});

test(
  "the default-off application cannot use an existing valid invitation",
  { timeout: 60_000 },
  async () => {
    const fixture = await invitationFixture();
    const publication = await fixture.publish();
    const inviting = await invitationToken(await publication.issue());
    const ordinary = await fixture.publish("open");
    assert.match(ordinary.version.publicToken ?? "", /^[A-Za-z0-9_-]{43}$/);
    const evidence = fixture.stack.composeWithInput(
      JSON.stringify({
        invitation: inviting,
        ordinary: ordinary.version.publicToken,
        survey: publication.id,
      }),
      "run",
      "-T",
      "--rm",
      "--no-deps",
      "-e",
      "HELPINSIGHTS_SYNTHETIC_INVITATION_LINKS=",
      "--entrypoint",
      "node",
      "app",
      "--input-type=module",
      "-e",
      `
      import assert from 'node:assert/strict';
      import {spawn} from 'node:child_process';
      import {once} from 'node:events';
      import {setTimeout as delay} from 'node:timers/promises';
      import {readFileSync} from 'node:fs';
      assert.equal(process.argv.length, 1, 'fixture data must stay out of the command line');
      const {invitation,ordinary,survey} = JSON.parse(readFileSync(0, 'utf8'));
      const server = spawn(process.execPath, ['apps/api/main.ts'], { stdio: 'inherit' });
      const exited = once(server, 'exit');
      try {
        assert.equal(process.env.HELPINSIGHTS_SYNTHETIC_INVITATION_LINKS, '');
        const origin = 'http://127.0.0.1:3000';
        let ready = false;
        for (let attempt = 0; attempt < 40; attempt++) {
          const probe = await fetch(origin + '/api/v1/health/ready').catch(() => undefined);
          if (probe?.ok) { ready = true; break; }
          await delay(250);
        }
        assert.ok(ready);
        const home = await fetch(origin);
        assert.equal(home.status,200);
        assert.match(await home.text(), /data-synthetic-invitation-links="false"/);
        assert.equal((await fetch(origin + '/invite')).status,404);
        const headers = {'X-Survey-Invitation': invitation};
        const guest = origin + '/api/v1/public/invitation';
        assert.equal((await fetch(guest,{headers})).status,404);
        assert.equal((await fetch(guest + '/responses',{method:'POST',headers})).status,404);
        assert.equal((await fetch(origin + '/api/v1/surveys/' + survey + '/invitations',{method:'POST'})).status,404);
        assert.equal((await fetch(origin + '/api/v1/public/s/' + ordinary)).status,200);
        console.log('Verified default-off runtime with an active synthetic invitation');
      } finally {
        server.kill('SIGTERM');
        await exited;
      }
    `,
    );
    assert.match(evidence, /Verified default-off runtime/);
  },
);
