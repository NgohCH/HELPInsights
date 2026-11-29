import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { universityResearchAuthor } from "../fixtures/research-consent.ts";
import { definition, surveyFixture } from "../fixtures/survey.ts";

type Publication = { id: string; publicToken: string };
const maxMessage = "This survey has reached its response limit";
const mismatchMessage = "This submission key was used with different answers";

async function setup() {
  const fixture = surveyFixture();
  const api = fixture.stack.baseUrl() + "/api/v1";
  const author = {
    Authorization: "Bearer " + fixture.ownerToken,
    "Content-Type": "application/json",
    Connection: "close",
  };
  const created = await fetch(api + "/surveys", {
    method: "POST",
    headers: author,
    body: JSON.stringify({
      workspaceId: fixture.workspace,
      title: definition.title,
      privacyMode: "anonymous",
      retentionPolicyId: fixture.retentionPolicy,
    }),
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.match(id, /^[a-f0-9-]{36}$/);
  const endpoint = api + "/surveys/" + id;
  const draft = await fetch(endpoint + "/draft", {
    method: "PUT",
    headers: { ...author, "If-Match": created.headers.get("etag")! },
    body: JSON.stringify(definition),
  });
  assert.equal(draft.status, 200);
  const publish = (body: object, identity: Record<string, string> = author) =>
    fetch(endpoint + "/publish", {
      method: "POST",
      headers: {
        ...identity,
        Connection: "close",
        "If-Match": draft.headers.get("etag")!,
      },
      body: JSON.stringify(body),
    });
  const submit = (version: Publication, key = randomUUID(), value = "useful") =>
    fetch(api + "/public/s/" + version.publicToken + "/responses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Connection: "close",
        "Idempotency-Key": key,
      },
      body: JSON.stringify({
        surveyVersionId: version.id,
        answers: [{ questionId: "rating", value }],
      }),
    });
  const count = (version: Publication) =>
    fixture.sql(
      `SELECT count(*) FROM public.responses WHERE survey_version_id = '${version.id}'`,
    );
  const read = (version: Publication) =>
    fetch(api + "/public/s/" + version.publicToken, {
      headers: { Connection: "close" },
    });
  return { ...fixture, id, publish, submit, count, read };
}

async function conflict(response: Response, expectedMessage: string) {
  assert.equal(response.status, 409);
  const { requestId, ...body } = await response.json();
  assert.match(requestId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(body, { code: "CONFLICT", message: expectedMessage });
}

test("admin response-limit policy governs new versions and preserves existing receipts", async () => {
  const fixture = await setup();
  const { sql, publish, submit, workspace, stack } = fixture;
  const principal = universityResearchAuthor(fixture);
  const owner = sql(
    `SELECT user_id FROM public.workspace_memberships WHERE workspace_id='${workspace}' AND role='owner'`,
  );
  const endpoint = stack.baseUrl() + "/api/v1/admin/tools/response-limit";
  const settings = (body: object) =>
    fetch(endpoint, {
      method: "POST",
      headers: principal,
      body: JSON.stringify(body),
    });
  assert.equal((await settings({ action: "mode", mode: "off" })).status, 403);
  sql(`INSERT INTO public.system_administrators VALUES ('${owner}')`);
  const publicToken = randomBytes(32).toString("base64url");
  const publicHash = createHash("sha256").update(publicToken).digest("hex");
  const publicSubject = randomUUID();
  const publicIssuer = "http://public-oidc-simulator:3002";
  sql(`INSERT INTO public.workspace_memberships(workspace_id,user_id,role)
        VALUES ('${fixture.outside}','${owner}','editor');
      INSERT INTO public.public_creator_approvals(issuer,subject,user_id,workspace_id,approved_by)
        VALUES ('${publicIssuer}','${publicSubject}','${owner}','${workspace}','${owner}');
      SELECT public.issue_public_creator_session('${publicIssuer}','${publicSubject}',decode('${publicHash}','hex'));`);
  const publicCreator = {
    Cookie: "__Host-helpinsights-public-session=" + publicToken,
    Origin: stack.baseUrl(),
    "Content-Type": "application/json",
  };
  const set = async (body: object) =>
    assert.equal((await settings(body)).status, 200);
  try {
    const original = await publish({ responseLimit: 1 });
    assert.equal(original.status, 201);
    const version = await original.json();
    const key = randomUUID();
    const first = await submit(version, key);
    assert.equal(first.status, 201);
    const receipt = await first.json();
    await set({ action: "mode", mode: "off" });
    assert.deepEqual(
      sql(`BEGIN;
      SET LOCAL ROLE helpinsights_app;
      SET LOCAL helpinsights.actor_id = '${owner}';
      INSERT INTO public.survey_versions (survey_id,version,definition,hash)
      SELECT id,2,draft,repeat('0',64) FROM public.surveys WHERE id='${fixture.id}';
      SELECT public.register_capped_publication(decode(repeat('a',64),'hex'),id,1)
      FROM public.survey_versions WHERE survey_id='${fixture.id}' AND version=2;
      SELECT has_function_privilege(current_user,'public.insert_capped_publication(bytea,uuid,integer)','EXECUTE');
      ROLLBACK;`).split(/\r?\n/),
      ["f", "f"],
    );
    assert.equal((await publish({ responseLimit: 1 }, principal)).status, 403);
    assert.equal(
      sql(
        `SELECT count(*) FROM public.survey_versions WHERE survey_id='${fixture.id}'`,
      ),
      "1",
    );
    assert.equal((await publish({})).status, 201);
    const retry = await submit(version, key);
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), receipt);
    await conflict(await submit(version), maxMessage);
    await set({ action: "mode", mode: "university" });
    assert.equal(
      (await publish({ responseLimit: 1 }, publicCreator)).status,
      403,
    );
    assert.equal((await publish({ responseLimit: 1 })).status, 403);
    assert.equal((await publish({ responseLimit: 1 }, principal)).status, 201);
    await set({ action: "mode", mode: "approved" });
    const grant = {
      workspaceId: workspace,
      subjectType: "user",
      subjectId: owner,
    };
    assert.equal((await publish({ responseLimit: 1 }, principal)).status, 403);
    await set({ action: "grant", ...grant });
    assert.equal(
      (await publish({ responseLimit: 1 }, publicCreator)).status,
      201,
    );
    await set({ action: "grant", ...grant, workspaceId: fixture.outside });
    const outside = await fetch(
      stack.baseUrl() +
        "/api/v1/workspaces/" +
        fixture.outside +
        "/tools/response-limit",
      { headers: publicCreator },
    );
    assert.equal(outside.status, 200);
    assert.deepEqual(await outside.json(), { allowed: false });
    await set({ action: "revoke", ...grant, workspaceId: fixture.outside });
    assert.equal((await publish({ responseLimit: 1 }, principal)).status, 201);
    await set({ action: "revoke", ...grant });
    assert.equal((await publish({ responseLimit: 1 }, principal)).status, 403);
  } finally {
    await set({ action: "mode", mode: "all" });
    sql(`DELETE FROM public.system_administrators WHERE user_id='${owner}'`);
  }
});

test("a public publication cap atomically admits two new responses and preserves their exact retries", async () => {
  const { publish, submit, count, read, sql } = await setup();
  const published = await publish({ responseLimit: 2 });
  assert.equal(
    published.status,
    201,
    "an ordinary publication accepts a response limit",
  );
  const original: Publication = await published.json();
  assert.match(original.id, /^[a-f0-9-]{36}$/);

  const keys = Array.from({ length: 12 }, () => randomUUID());
  const attempts = await Promise.all(keys.map((key) => submit(original, key)));
  const accepted = attempts.flatMap((response, index) =>
    response.status === 201 ? [{ response, key: keys[index] }] : [],
  );
  assert.equal(accepted.length, 2);
  for (const response of attempts)
    if (response.status !== 201) await conflict(response, maxMessage);
  assert.equal(count(original), "2");

  const [{ response, key }] = accepted;
  const receipt = await response.json();
  assert.match(receipt.receiptId, /^[a-f0-9-]{36}$/);
  assert.ok(Number.isFinite(Date.parse(receipt.acceptedAt)));
  assert.deepEqual(Object.keys(receipt).sort(), ["acceptedAt", "receiptId"]);
  assert.equal(
    sql(`SELECT answers->0->>'value' FROM public.responses
      WHERE id = '${receipt.receiptId}' AND survey_version_id = '${original.id}'`),
    "useful",
  );
  const replay = await submit(original, key);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), receipt);
  await conflict(await submit(original, key, "not_useful"), mismatchMessage);
  await conflict(await submit(original), maxMessage);
  // The unchanged ordinary database entry point must raise, not return a successful row to an older app.
  sql(`
    DO $cap_probe$
    BEGIN
      PERFORM accepted.outcome
      FROM public.distributions d
      CROSS JOIN LATERAL public.accept_response(
        d.token_hash, d.survey_version_id, decode(repeat('a', 64), 'hex'),
        decode(repeat('b', 64), 'hex'), '[{"questionId":"rating","value":"useful"}]'::jsonb, false
      ) accepted
      WHERE d.survey_version_id = '${original.id}';
      RAISE EXCEPTION 'Full publication returned an outcome through the legacy entry point';
    EXCEPTION WHEN SQLSTATE 'P0401' THEN NULL;
    END $cap_probe$;
  `);

  const newer = await publish({ eligibilityMode: "open", responseLimit: 1 });
  assert.equal(newer.status, 201);
  const later: Publication = await newer.json();
  assert.match(later.id, /^[a-f0-9-]{36}$/);
  assert.notEqual(later.id, original.id);
  const laterResponse = await submit(later, key, "not_useful");
  assert.equal(laterResponse.status, 201);
  assert.notEqual((await laterResponse.json()).receiptId, receipt.receiptId);
  await conflict(await submit(later), maxMessage);
  const oldReplay = await submit(original, key);
  assert.equal(oldReplay.status, 200);
  assert.deepEqual(await oldReplay.json(), receipt);
  await conflict(await submit(original), maxMessage);
  assert.equal(count(original), "2");
  assert.equal(count(later), "1");

  const opened = await read(original);
  assert.equal(opened.status, 200);
  assert.deepEqual(await opened.json(), {
    surveyVersionId: original.id,
    definition,
  });
  assert.equal(
    sql(`
      SELECT string_agg(response_limit || ':' || accepted_count, ',' ORDER BY response_limit DESC)
      FROM public.publication_response_caps
      WHERE survey_version_id IN ('${original.id}', '${later.id}')
    `),
    "2:2,1:1",
  );
  assert.equal(
    sql(`
      SELECT has_any_column_privilege('helpinsights_app', 'public.publication_response_caps', 'SELECT, INSERT, UPDATE'),
             has_table_privilege('helpinsights_app', 'public.publication_response_caps', 'DELETE, TRUNCATE')
    `),
    "f|f",
  );
});

test("invalid caps and incompatible audiences leave the saved draft unpublished", async () => {
  const fixture = await setup();
  const { id, publish, sql, workspace } = fixture;
  const university = universityResearchAuthor(fixture);
  const policy = randomUUID();
  sql(`INSERT INTO public.university_eligibility_policies
    (id, workspace_id, code, version, approved_at)
    VALUES ('${policy}', '${workspace}', 'synthetic-response-limit', 1, now())`);
  const restricted = [
    { eligibilityMode: "university", universityPolicyId: policy },
    { eligibilityMode: "invitation" },
    { eligibilityMode: "open", researchConsent: "synthetic" },
  ];
  for (const responseLimit of [0, -1, 1.5, 10_001, "2", null, true]) {
    assert.equal((await publish({ responseLimit })).status, 400);
  }
  for (const publication of restricted) {
    assert.equal(
      (await publish({ ...publication, responseLimit: 2 }, university)).status,
      400,
    );
  }
  assert.equal(
    sql(`SELECT status, (SELECT count(*) FROM public.survey_versions WHERE survey_id = '${id}')
      FROM public.surveys WHERE id = '${id}'`),
    "draft|0",
  );

  // Each restriction is independently available to this author without a cap.
  for (const publication of restricted) {
    assert.equal((await publish(publication, university)).status, 201);
  }
  assert.equal((await publish({ responseLimit: 10_000 })).status, 201);
});

test("capped registration respects the app role's approved public creator workspace", async () => {
  const { id, workspace, outside, sql } = await setup();
  const actor = sql(`SELECT user_id FROM public.workspace_memberships
    WHERE workspace_id = '${workspace}' AND role = 'owner'`);
  assert.match(actor, /^[a-f0-9-]{36}$/);
  const version = randomUUID();
  const tokenHash = randomUUID().replaceAll("-", "").repeat(2);

  assert.equal(
    sql(`
      BEGIN;
      INSERT INTO public.workspace_memberships (workspace_id, user_id, role)
      VALUES ('${outside}', '${actor}', 'editor');
      SET LOCAL ROLE helpinsights_app;
      SET LOCAL helpinsights.actor_id = '${actor}';
      SET LOCAL helpinsights.public_creator_workspace = '${workspace}';
      INSERT INTO public.survey_versions (id, survey_id, version, definition, hash)
      SELECT '${version}', id, 1, draft, repeat('0', 64)
      FROM public.surveys WHERE id = '${id}';
      SET LOCAL helpinsights.public_creator_workspace = '${outside}';
      SELECT public.register_capped_publication(decode('${tokenHash}', 'hex'), '${version}', 1);
      SET LOCAL helpinsights.public_creator_workspace = '${workspace}';
      SELECT public.register_capped_publication(decode('${tokenHash}', 'hex'), '${version}', 1);
      SELECT public.register_capped_publication(decode('${tokenHash}', 'hex'), '${version}', 2);
      ROLLBACK;
    `)
      .split(/\r?\n/)
      .join("|"),
    "f|t|f",
  );
});

test("migration 040 preserves a legacy receipt and restores a partially filled cap", () => {
  const { stack } = surveyFixture();
  const postgres = (...args: string[]) =>
    stack.compose("exec", "-T", "postgres", ...args).trim();
  const before = "cap_upgrade";
  const after = "cap_restore";
  const sql = (db: string, query: string) =>
    postgres(
      "psql",
      "-XAtq",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "helpinsights",
      "-d",
      db,
      "-c",
      query,
    );
  const migrateThrough = (count: number) =>
    stack.compose(
      "run",
      "--rm",
      "--no-deps",
      "--entrypoint",
      "node",
      "migrate",
      "--input-type=module",
      "-e",
      `
      import pg from 'pg';
      import { loadMigrations, migrate } from './packages/database/migrate.ts';
      const url = new URL(process.env.DATABASE_URL);
      url.pathname = '/cap_upgrade';
      const pool = new pg.Pool({connectionString:url.toString()});
      try {
        const migrations = (await loadMigrations()).slice(0, ${count});
        if (Number(migrations.at(-1).name.slice(0,3)) !== ${count}) throw Error('Missing migration');
        await migrate(pool, migrations);
      } finally { await pool.end(); }
    `,
    );
  const hash = (digit: string) => `decode(repeat('${digit}',64),'hex')`;
  const legacyVersion = randomUUID();
  const limitedVersion = randomUUID();
  const survey = randomUUID();
  const workspace = randomUUID();
  const policy = randomUUID();
  const accept = (version: string, distribution: string, key: string) =>
    `SELECT outcome || '|' || receipt_id FROM public.accept_response(${hash(distribution)}, '${version}', ${hash(key)}, ${hash("d")}, '[]')`;
  postgres("createdb", "-U", "helpinsights", before);
  postgres("createdb", "-U", "helpinsights", after);
  try {
    migrateThrough(39);
    sql(
      before,
      `WITH o AS (INSERT INTO public.organisations(name) VALUES ('Sample university') RETURNING id)
      INSERT INTO public.workspaces(id,organisation_id,name) SELECT '${workspace}',id,'Sample department' FROM o;
      INSERT INTO public.retention_policies(id,workspace_id,days_after_close) VALUES ('${policy}','${workspace}',90);
      INSERT INTO public.surveys(id,workspace_id,title,privacy_mode,status,retention_policy_id)
        VALUES ('${survey}','${workspace}','Sample poll','anonymous','published','${policy}');
      INSERT INTO public.survey_versions(id,survey_id,version,definition,hash)
        VALUES ('${legacyVersion}','${survey}',1,'{}',repeat('1',64));
      INSERT INTO public.distributions(token_hash,survey_version_id) VALUES (${hash("a")},'${legacyVersion}');`,
    );
    const receipt = sql(before, accept(legacyVersion, "a", "1"));
    assert.match(receipt, /^accepted\|[a-f0-9-]{36}$/);
    migrateThrough(40);
    assert.equal(
      sql(before, accept(legacyVersion, "a", "1")),
      receipt.replace("accepted", "retry"),
    );
    assert.equal(
      sql(before, "SELECT count(*) FROM public.publication_response_caps"),
      "0",
    );
    sql(
      before,
      `INSERT INTO public.survey_versions(id,survey_id,version,definition,hash)
      VALUES ('${limitedVersion}','${survey}',2,'{}',repeat('2',64));
      INSERT INTO public.distributions(token_hash,survey_version_id) VALUES (${hash("b")},'${limitedVersion}');
      INSERT INTO public.publication_response_caps(survey_version_id,response_limit) VALUES ('${limitedVersion}',2);`,
    );
    const limited = sql(before, accept(limitedVersion, "b", "2"));
    assert.match(limited, /^accepted\|[a-f0-9-]{36}$/);
    postgres(
      "pg_dump",
      "-U",
      "helpinsights",
      "-Fc",
      "-f",
      "/tmp/cap-upgrade.dump",
      before,
    );
    postgres(
      "pg_restore",
      "-U",
      "helpinsights",
      "--exit-on-error",
      "-d",
      after,
      "/tmp/cap-upgrade.dump",
    );
    const count =
      "SELECT accepted_count || '/' || response_limit FROM public.publication_response_caps";
    assert.equal(sql(after, count), "1/2");
    assert.equal(
      sql(after, accept(limitedVersion, "b", "2")),
      limited.replace("accepted", "retry"),
    );
    assert.match(sql(after, accept(limitedVersion, "b", "3")), /^accepted\|/);
    sql(
      after,
      `DO $$ BEGIN
      PERFORM * FROM (${accept(limitedVersion, "b", "4")}) AS submission;
      RAISE EXCEPTION 'Expected limit on restored publication';
      EXCEPTION WHEN SQLSTATE 'P0401' THEN NULL;
    END $$;`,
    );
    assert.equal(sql(after, count), "2/2");
    const finalReceipt = sql(before, accept(limitedVersion, "b", "3"));
    assert.match(finalReceipt, /^accepted\|/);
    migrateThrough(41);
    assert.equal(sql(before, count), "2/2");
    const upgradeOwner = randomUUID();
    sql(
      before,
      `INSERT INTO public.users(id,display_name) VALUES ('${upgradeOwner}','Sample publisher');
      INSERT INTO public.workspace_memberships(workspace_id,user_id,role) VALUES ('${workspace}','${upgradeOwner}','owner')`,
    );
    function legacyRegistration() {
      const newVersion = randomUUID();
      return sql(
        before,
        `BEGIN;
        SET LOCAL ROLE helpinsights_app;
        SET LOCAL helpinsights.actor_id = '${upgradeOwner}';
        INSERT INTO public.survey_versions(id,survey_id,version,definition,hash)
        VALUES ('${newVersion}','${survey}',3,'{}',repeat('3',64));
        SELECT public.register_capped_publication(${hash("c")},'${newVersion}',4);
        ROLLBACK;`,
      );
    }
    assert.equal(legacyRegistration(), "t");
    assert.equal(
      sql(
        before,
        "SELECT mode FROM public.creator_tool_settings WHERE tool='response-limit'",
      ),
      "all",
    );
    sql(
      before,
      "UPDATE public.creator_tool_settings SET mode='off' WHERE tool='response-limit'",
    );
    assert.equal(legacyRegistration(), "f");
    assert.equal(
      sql(before, accept(limitedVersion, "b", "2")),
      limited.replace("accepted", "retry"),
    );
    assert.equal(
      sql(before, accept(legacyVersion, "a", "1")),
      receipt.replace("accepted", "retry"),
    );
    assert.equal(
      sql(before, accept(limitedVersion, "b", "3")),
      finalReceipt.replace("accepted", "retry"),
    );
    sql(
      before,
      `DO $$ BEGIN
      PERFORM * FROM (${accept(limitedVersion, "b", "4")}) AS submission;
      RAISE EXCEPTION 'Expected the upgraded cap to remain full';
      EXCEPTION WHEN SQLSTATE 'P0401' THEN NULL;
    END $$;`,
    );
    assert.match(sql(before, accept(legacyVersion, "a", "5")), /^accepted\|/);
    assert.equal(sql(before, count), "2/2");
  } finally {
    postgres("dropdb", "-U", "helpinsights", after);
    postgres("dropdb", "-U", "helpinsights", before);
  }
});
