import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const entry = "packages/database/first-admin-setup.ts";
const issuer = "http://oidc-simulator:3002";
const subject = "synthetic-admin-account";
const database = "helpinsights_first_admin_aabbccddeeff";
const loopback = "postgresql://unused:SYNTHETIC_SECRET@127.0.0.1:5432/";
const sentinel = "SYNTHETIC_DATABASE_QUERY";
const databaseProbe =
  "data:text/javascript," +
  encodeURIComponent(`
    import { createRequire } from "node:module";
    const pg = createRequire(${JSON.stringify(import.meta.url)})("pg");
    pg.Pool.prototype.query = async () => {
      process.stderr.write(${JSON.stringify(sentinel)});
      return { rows: [{ completed: true }] };
    };
  `);

test("first administrator is an explicit, separate localhost setup command", () => {
  const { scripts } = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  );
  assert.equal(scripts["first-admin:setup"], "node " + entry);
  assert.equal(scripts["install:demo"], "node scripts/local-install.ts");
});

test("the valid synthetic target reaches the database boundary with redacted output", () => {
  const result = run({});
  assert.equal(result.status, 0);
  assert.match(
    result.stdout,
    /^FIRST_ADMIN_SETUP \{"status":"COMPLETED"\}\r?\n$/,
  );
  assert.equal(result.stderr, sentinel);
});

test("first administrator denies each non-synthetic or external target before issuing SQL", () => {
  denied({ NODE_ENV: "production" });
  denied({ HELPINSIGHTS_DEV_FIRST_ADMIN_SETUP: undefined });
  denied({ DATABASE_URL: loopback + "helpinsights_fixture" });
  denied({
    DATABASE_URL:
      "postgresql://unused:SYNTHETIC_SECRET@test-db.invalid:5432/" + database,
  });
  denied({
    DATABASE_URL:
      "postgresql://unused:SYNTHETIC_SECRET@postgres:5432/" + database,
    HELPINSIGHTS_TEST_PROJECT: "shared-project",
  });
});

function denied(overrides: NodeJS.ProcessEnv) {
  const result = run(overrides);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^FIRST_ADMIN_SETUP \{"status":"DENIED"\}\r?\n$/);
  assert.equal(result.stderr, "");
}

function run(overrides: NodeJS.ProcessEnv) {
  const proof = randomBytes(32).toString("base64url");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "test",
    HELPINSIGHTS_DEV_FIRST_ADMIN_SETUP: "synthetic",
    DATABASE_URL: loopback + database,
    ...overrides,
  };
  if (
    Object.hasOwn(overrides, "HELPINSIGHTS_DEV_FIRST_ADMIN_SETUP") &&
    overrides.HELPINSIGHTS_DEV_FIRST_ADMIN_SETUP === undefined
  )
    delete env.HELPINSIGHTS_DEV_FIRST_ADMIN_SETUP;
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      databaseProbe,
      fileURLToPath(new URL("../../" + entry, import.meta.url)),
      "--issuer",
      issuer,
      "--subject",
      subject,
    ],
    { env, input: proof + "\n", encoding: "utf8", timeout: 5_000 },
  );
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  const output = result.stdout + result.stderr;
  assert.ok(!output.includes(proof));
  assert.ok(!output.includes(issuer));
  assert.ok(!output.includes(subject));
  assert.doesNotMatch(output, /SYNTHETIC_SECRET|test-db\.invalid/);
  return result;
}
