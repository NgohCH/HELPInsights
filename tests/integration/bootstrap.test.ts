import assert from "node:assert/strict";
import { runningTestStack } from "../../scripts/test-docker.ts";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const stack = runningTestStack();
const { compose } = stack;

function sql(statement: string) {
  return compose(
    "exec",
    "-T",
    "postgres",
    "psql",
    "-XAtq",
    "-v",
    "ON_ERROR_STOP=1",
    "-U",
    "helpinsights",
    "-d",
    "helpinsights",
    "-c",
    statement,
  ).trim();
}

async function health(name: "live" | "ready") {
  return fetch(new URL("/api/v1/health/" + name, stack.baseUrl()), {
    headers: { Connection: "close" },
    signal: AbortSignal.timeout(4_000),
  });
}

async function waitForAppReadiness(stage: string) {
  const deadline = Date.now() + 10_000;
  let observation = "no response";
  do {
    const result = await health("ready").catch((error: unknown) => error);
    if (result instanceof Response) {
      observation = "HTTP " + result.status;
      if (result.status === 200) {
        assert.deepEqual(await result.json(), { status: "ok" });
        return;
      }
      await result.body?.cancel();
    } else if (result instanceof Error) {
      observation = result.message;
    }
    await delay(250);
  } while (Date.now() < deadline);
  assert.fail(
    stage + " did not restore app readiness. Last probe: " + observation,
  );
}

test("readiness depends on migrated PostgreSQL and boot preserves data after a database interruption", async () => {
  const ready = await health("ready");
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { status: "ok" });
  const migrations = sql(
    "SELECT name || ':' || checksum FROM schema_migrations ORDER BY name",
  );
  assert.match(migrations, /^001-organisations\.sql:[a-f0-9]{64}$/m);
  const organisation = sql(
    "INSERT INTO organisations (name) VALUES ('Recovery fixture') RETURNING id",
  );

  compose("stop", "postgres");
  try {
    const unavailable = await health("ready");
    assert.equal(unavailable.status, 503);
    assert.equal((await unavailable.json()).code, "UNAVAILABLE");
    assert.equal((await health("live")).status, 200);
  } finally {
    compose("up", "-d", "--wait", "--wait-timeout", "45", "postgres");
  }

  await waitForAppReadiness("PostgreSQL recovery with the app still running");
  compose("run", "--rm", "--no-deps", "migrate");
  compose("restart", "app");
  await waitForAppReadiness("Application restart");
  assert.equal(
    sql("SELECT name || ':' || checksum FROM schema_migrations ORDER BY name"),
    migrations,
  );
  assert.equal(
    sql("SELECT name FROM organisations WHERE id = '" + organisation + "'"),
    "Recovery fixture",
  );
});
