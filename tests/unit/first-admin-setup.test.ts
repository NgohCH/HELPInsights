import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const entry = "packages/database/first-admin-setup.ts";
const issuer = "http://oidc-simulator:3002";
const subject = "synthetic-admin-account";

test("first administrator is an explicit, separate localhost setup command", () => {
  const { scripts } = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  );
  assert.equal(scripts["first-admin:setup"], "node " + entry);
  assert.equal(scripts["install:demo"], "node scripts/local-install.ts");
});

test("first administrator refuses a non-synthetic environment and redacts the setup proof", () => {
  denied({
    NODE_ENV: "production",
    HELPINSIGHTS_DEV_FIRST_ADMIN_SETUP: "synthetic",
  });
  denied({ NODE_ENV: "test", HELPINSIGHTS_DEV_FIRST_ADMIN_SETUP: undefined });
});

test("first administrator refuses an external database even in synthetic mode", () => {
  denied({
    NODE_ENV: "test",
    HELPINSIGHTS_DEV_FIRST_ADMIN_SETUP: "synthetic",
    DATABASE_URL:
      "postgresql://unused:SYNTHETIC_SECRET@test-db.invalid:5432/helpinsights_fixture",
  });
});

function denied(overrides: NodeJS.ProcessEnv) {
  const proof = randomBytes(32).toString("base64url");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL:
      "postgresql://unused:SYNTHETIC_SECRET@127.0.0.1:1/helpinsights_fixture",
    ...overrides,
  };
  if (overrides.HELPINSIGHTS_DEV_FIRST_ADMIN_SETUP === undefined)
    delete env.HELPINSIGHTS_DEV_FIRST_ADMIN_SETUP;
  const result = spawnSync(
    process.execPath,
    [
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
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^FIRST_ADMIN_SETUP \{"status":"DENIED"\}\r?\n$/);
  const output = result.stdout + result.stderr;
  assert.ok(!output.includes(proof));
  assert.ok(!output.includes(issuer));
  assert.ok(!output.includes(subject));
  assert.doesNotMatch(output, /SYNTHETIC_SECRET|test-db\.invalid/);
}
