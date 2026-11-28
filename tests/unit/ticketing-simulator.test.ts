import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL("../../apps/worker/ticketing-simulator.ts", import.meta.url),
);
const relayKey = randomBytes(32).toString("hex");
const controlKey = randomBytes(32).toString("hex");
const ticketShape = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function configuration(directory: string, mode = "test"): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NODE_ENV: mode,
    HELPINSIGHTS_TEST_TICKETING_HOST: "127.0.0.1",
    HELPINSIGHTS_TEST_TICKETING_PORT: "0",
    HELPINSIGHTS_TEST_TICKETING_DATA_DIR: directory,
    HELPINSIGHTS_TEST_TICKETING_RELAY_KEY: relayKey,
    HELPINSIGHTS_TEST_TICKETING_CONTROL_KEY: controlKey,
  };
}

async function close(child: ChildProcess) {
  if (
    child.pid === undefined ||
    child.exitCode !== null ||
    child.signalCode !== null
  )
    return;
  const exited = once(child, "exit");
  child.kill();
  await exited;
}

async function receiver(directory: string) {
  const child = spawn(process.execPath, [script], {
    env: configuration(directory),
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logs: string[] = [];
  child.stderr.setEncoding("utf8").on("data", (part: string) => {
    logs.push(part);
  });
  try {
    const port = await new Promise<string>((resolve, reject) => {
      let output = "";
      const timeout = setTimeout(
        () => reject(new Error("Synthetic Ticketing receiver did not start")),
        4_000,
      );
      child.once("error", reject);
      child.once("exit", (code) => {
        clearTimeout(timeout);
        reject(
          new Error(
            "Synthetic Ticketing receiver exited " +
              code +
              "\n" +
              logs.join(""),
          ),
        );
      });
      child.stdout.setEncoding("utf8").on("data", (part: string) => {
        logs.push(part);
        output += part;
        const ready = /^Synthetic Ticketing listening on ([0-9]+)$/m.exec(
          output,
        );
        if (ready) {
          clearTimeout(timeout);
          resolve(ready[1]);
        }
      });
    });
    return {
      origin: "http://127.0.0.1:" + port,
      logs,
      close: () => close(child),
    };
  } catch (error) {
    await close(child);
    throw error;
  }
}

function payload() {
  return {
    eventId: randomUUID(),
    category: "campus_facilities",
    priority: "normal",
    sanitisedSummary:
      "Review a campus facilities concern identified in the synthetic exercise.",
  };
}

function create(
  origin: string,
  body: ReturnType<typeof payload>,
  key = relayKey,
) {
  return fetch(origin + "/tickets", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
      "Idempotency-Key": body.eventId,
    },
    body: JSON.stringify(body),
  });
}

test(
  "concurrent replay yields one durable ticket and changed approvals conflict",
  { timeout: 10_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "helpinsights-ticketing-"));
    const started: Awaited<ReturnType<typeof receiver>>[] = [];
    try {
      const original = await receiver(directory);
      started.push(original);
      const event = payload();
      const [first, duplicate] = await Promise.all([
        create(original.origin, event),
        create(original.origin, event),
      ]);
      assert.deepEqual([first.status, duplicate.status].sort(), [200, 201]);
      const receipt = await first.json();
      assert.deepEqual(await duplicate.json(), receipt);
      assert.match(receipt.id, ticketShape);
      assert.deepEqual(receipt, {
        id: receipt.id,
        status: "open",
        revision: 1,
      });
      const changed = { ...event, priority: "high" };
      assert.equal((await create(original.origin, changed)).status, 409);

      await original.close();
      const restarted = await receiver(directory);
      started.push(restarted);
      const replay = await create(restarted.origin, event);
      assert.equal(replay.status, 200);
      assert.deepEqual(await replay.json(), receipt);
      const lookup = await fetch(
        restarted.origin + "/tickets/by-event/" + event.eventId,
        {
          headers: { Authorization: "Bearer " + relayKey },
        },
      );
      assert.equal(lookup.status, 200);
      assert.deepEqual(await lookup.json(), receipt);
      const output = started.flatMap(({ logs }) => logs).join("");
      for (const value of [relayKey, controlKey, event.sanitisedSummary]) {
        assert.equal(output.includes(value), false);
      }
    } finally {
      await Promise.all(started.map(({ close }) => close()));
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "only fixture control advances status and it cannot skip or replay a revision",
  { timeout: 10_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "helpinsights-ticketing-"));
    const started: Awaited<ReturnType<typeof receiver>>[] = [];
    try {
      const original = await receiver(directory);
      started.push(original);
      const event = payload();
      const created = await create(original.origin, event);
      assert.equal(created.status, 201);
      const { id } = await created.json();
      function advance(
        origin: string,
        status: string,
        expectedRevision: number,
        key = controlKey,
      ) {
        return fetch(origin + "/_fixture/tickets/" + id + "/status", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + key,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ status, expectedRevision }),
        });
      }
      const read = (origin: string, key: string) =>
        fetch(origin + "/tickets/" + id, {
          headers: { Authorization: "Bearer " + key },
        });
      assert.equal((await read(original.origin, controlKey)).status, 401);
      assert.equal(
        (await create(original.origin, payload(), controlKey)).status,
        401,
      );
      assert.equal(
        (await advance(original.origin, "acknowledged", 1, relayKey)).status,
        401,
      );
      assert.equal((await advance(original.origin, "resolved", 1)).status, 409);
      const attempts = await Promise.all([
        advance(original.origin, "acknowledged", 1),
        advance(original.origin, "acknowledged", 1),
      ]);
      assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 409]);

      await original.close();
      const restarted = await receiver(directory);
      started.push(restarted);
      const afterRestart = await read(restarted.origin, relayKey);
      assert.equal(afterRestart.status, 200);
      assert.deepEqual(await afterRestart.json(), {
        id,
        status: "acknowledged",
        revision: 2,
      });
      assert.deepEqual(await (await create(restarted.origin, event)).json(), {
        id,
        status: "acknowledged",
        revision: 2,
      });
      assert.equal(
        (await advance(restarted.origin, "resolved", 1)).status,
        409,
      );
      const resolved = await advance(restarted.origin, "resolved", 2);
      assert.equal(resolved.status, 200);
      assert.deepEqual(await resolved.json(), {
        id,
        status: "resolved",
        revision: 3,
      });
      const closed = await advance(restarted.origin, "closed", 3);
      assert.equal(closed.status, 200);
      assert.deepEqual(await closed.json(), {
        id,
        status: "closed",
        revision: 4,
      });
      assert.equal(
        (await advance(restarted.origin, "acknowledged", 4)).status,
        409,
      );
      assert.deepEqual(await (await read(restarted.origin, relayKey)).json(), {
        id,
        status: "closed",
        revision: 4,
      });
    } finally {
      await Promise.all(started.map(({ close }) => close()));
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "the receiver refuses extra fields, arbitrary text, mismatched keys and oversized payloads",
  { timeout: 10_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "helpinsights-ticketing-"));
    try {
      const original = await receiver(directory);
      try {
        const event = payload();
        const extra = { ...event, reviewerId: "must-not-be-sent" };
        const freeText = {
          ...event,
          sanitisedSummary: "Synthetic free text not in the contract",
        };
        assert.equal((await create(original.origin, extra)).status, 400);
        assert.equal((await create(original.origin, freeText)).status, 400);
        assert.equal(
          (await create(original.origin, { ...event, category: "other" }))
            .status,
          400,
        );
        assert.equal(
          (await create(original.origin, { ...event, priority: "urgent" }))
            .status,
          400,
        );
        for (const [key, body] of [
          [randomUUID(), JSON.stringify(event)],
          [event.eventId, JSON.stringify(event) + " ".repeat(1024)],
        ]) {
          const response = await fetch(original.origin + "/tickets", {
            method: "POST",
            headers: {
              Authorization: "Bearer " + relayKey,
              "Content-Type": "application/json",
              "Idempotency-Key": key,
            },
            body,
          });
          assert.equal(response.status, 400);
        }
        const notCreated = await fetch(
          original.origin + "/tickets/by-event/" + event.eventId,
          {
            headers: { Authorization: "Bearer " + relayKey },
          },
        );
        assert.equal(notCreated.status, 404);
        const output = original.logs.join("");
        for (const value of [
          extra.reviewerId,
          freeText.sanitisedSummary,
          relayKey,
          controlKey,
        ])
          assert.equal(output.includes(value), false);
      } finally {
        await original.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test("production mode cannot start or log synthetic Ticketing credentials", async () => {
  const directory = await mkdtemp(join(tmpdir(), "helpinsights-ticketing-"));
  try {
    const result = spawnSync(process.execPath, [script], {
      env: configuration(directory, "production"),
      encoding: "utf8",
      timeout: 4_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /requires the test runtime/);
    assert.doesNotMatch(result.stdout, /listening/);
    assert.equal((result.stderr + result.stdout).includes(relayKey), false);
    assert.equal((result.stderr + result.stdout).includes(controlKey), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the receiver fails readiness when its disposable storage does not exist", async () => {
  const directory = await mkdtemp(join(tmpdir(), "helpinsights-ticketing-"));
  let started: Awaited<ReturnType<typeof receiver>> | undefined;
  try {
    await assert.rejects(async () => {
      started = await receiver(join(directory, "missing"));
    }, /Synthetic Ticketing storage is not writable/);
  } finally {
    await started?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test(
  "the fixture can hold a committed ticket acknowledgement for relay recovery tests",
  { timeout: 10_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "helpinsights-ticketing-"));
    try {
      const local = await receiver(directory);
      try {
        const event = payload();
        const fixturePath =
          local.origin +
          "/_fixture/tickets/by-event/" +
          event.eventId +
          "/acknowledgement";
        const control = (mode: "drop-and-hold" | "release", key = controlKey) =>
          fetch(fixturePath, {
            method: "POST",
            headers: {
              Authorization: "Bearer " + key,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ mode }),
          });
        const lookup = () =>
          fetch(local.origin + "/tickets/by-event/" + event.eventId, {
            headers: { Authorization: "Bearer " + relayKey },
          });
        assert.equal((await control("drop-and-hold", relayKey)).status, 401);
        assert.equal((await control("drop-and-hold")).status, 200);
        assert.equal((await lookup()).status, 404);
        await assert.rejects(create(local.origin, event));
        assert.equal((await lookup()).status, 503);
        assert.equal((await control("release")).status, 200);
        const observed = await lookup();
        assert.equal(observed.status, 200);
        const receipt = await observed.json();
        assert.match(receipt.id, ticketShape);
        const replay = await create(local.origin, event);
        assert.equal(replay.status, 200);
        assert.deepEqual(await replay.json(), receipt);
      } finally {
        await local.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
