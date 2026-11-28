import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  caseFixture,
  fixtureTicketRequest,
  pauseTicketingRelay,
} from "../fixtures/case-handoff.ts";

type Fixture = ReturnType<typeof caseFixture>;
type Delivery = {
  eventId: string;
  state: string;
  ticketId?: string;
  ticketStatus?: string;
  statusRevision?: number;
};

function reviewer(fixture: Fixture) {
  const origin = fixture.stack.baseUrl();
  const key = randomUUID();
  const headers = {
    Authorization: "Bearer " + fixture.token,
    Connection: "close",
  };
  const approve = () =>
    fetch(origin + fixture.path, {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(fixture.approval),
    });
  const endpoint = (id: string) => origin + "/api/v1/case-handoffs/" + id;
  const read = (id: string) => fetch(endpoint(id), { headers });
  return { approve, read, endpoint, key };
}

async function until<T>(
  read: () => T | Promise<T>,
  ready: (value: T) => boolean,
) {
  const deadline = Date.now() + 12_000;
  do {
    const value = await read();
    if (ready(value)) return value;
    await delay(180);
  } while (Date.now() < deadline);
  throw new Error(
    "The expected synthetic ticket delivery state did not appear",
  );
}

test("the approved reviewer can read only the queued synthetic case delivery projection", async () => {
  const fixture = caseFixture();
  const resume = pauseTicketingRelay(fixture.stack);
  try {
    const { approve, read, endpoint, key } = reviewer(fixture);
    const reply = await approve();
    assert.equal(reply.status, 202);
    const receipt = await reply.json();
    assert.equal(receipt.status, "queued");
    assert.equal(
      fixture.sql(
        `SELECT event_id || '|' || status FROM public.case_handoff_events WHERE idempotency_key = '${key}'`,
      ),
      receipt.eventId + "|queued",
    );

    const status = await read(receipt.eventId);
    assert.equal(status.status, 200, "the reviewer's delivery status route");
    assert.equal(status.headers.get("cache-control"), "no-store");
    assert.deepEqual(await status.json(), {
      eventId: receipt.eventId,
      state: "queued",
    });

    const replay = await approve();
    assert.equal(replay.status, 202);
    assert.deepEqual(await replay.json(), receipt);
    const resource = endpoint(receipt.eventId);
    const signedOut = await fetch(resource, {
      headers: { Connection: "close" },
    });
    assert.equal(signedOut.status, 401);
    for (const token of [fixture.ownerToken, fixture.outsiderToken]) {
      const unrelated = await fetch(resource, {
        headers: { Authorization: "Bearer " + token, Connection: "close" },
      });
      assert.equal(unrelated.status, 404);
      assert.doesNotMatch(await unrelated.text(), new RegExp(receipt.eventId));
    }
    assert.equal(
      fixture.sql(`SELECT
      has_table_privilege('helpinsights_ticket_relay', 'public.case_handoff_events', 'SELECT')
      OR has_table_privilege('helpinsights_ticket_relay', 'public.responses', 'SELECT')
      OR has_table_privilege('helpinsights_exporter', 'public.synthetic_case_deliveries', 'SELECT')
      OR has_table_privilege('helpinsights_app', 'public.synthetic_case_deliveries', 'SELECT')
    `),
      "f",
    );
  } finally {
    resume();
  }
});

test("a restarted relay reconciles an acknowledged-by-the-fixture case without a second create", async () => {
  const fixture = caseFixture();
  const resume = pauseTicketingRelay(fixture.stack);
  try {
    const { approve, read } = reviewer(fixture);
    const queued = await approve();
    assert.equal(queued.status, 202);
    const { eventId } = await queued.json();
    const fault = "/_fixture/tickets/by-event/" + eventId + "/acknowledgement";
    const byEvent = "/tickets/by-event/" + eventId;
    assert.equal(
      fixtureTicketRequest(fixture.stack, fault, { mode: "drop-and-hold" })
        .status,
      200,
    );

    resume();
    await until(
      () => fixtureTicketRequest(fixture.stack, byEvent).status,
      (status) => status === 503,
    );
    fixture.stack.compose("stop", "ticketing-relay");
    assert.equal(
      fixture.sql(
        `SELECT state || '|' || sends_started FROM public.synthetic_case_deliveries WHERE event_id = '${eventId}'`,
      ),
      "queued|1",
    );
    fixture.sql(
      `UPDATE public.case_handoff_basis SET revoked_at = now() WHERE id = '${fixture.basisRef}'`,
    );
    assert.equal(
      fixtureTicketRequest(fixture.stack, fault, { mode: "release" }).status,
      200,
    );
    const remote = fixtureTicketRequest<{
      id: string;
      status: string;
      revision: number;
    }>(fixture.stack, byEvent);
    assert.equal(remote.status, 200);

    resume();
    const result = await until(
      async () => {
        const status = await read(eventId);
        assert.equal(status.status, 200);
        return (await status.json()) as Delivery;
      },
      ({ state }) => state === "delivered",
    );
    assert.deepEqual(result, {
      eventId,
      state: "delivered",
      ticketId: remote.body.id,
      ticketStatus: "open",
      statusRevision: 1,
    });
    assert.equal(
      fixture.sql(`SELECT e.status || '|' || d.sends_started FROM public.case_handoff_events e
        JOIN public.synthetic_case_deliveries d USING (event_id) WHERE e.event_id = '${eventId}'`),
      "queued|1",
    );
  } finally {
    resume();
  }
});

test("a revoked basis cancels a fresh queued send", async () => {
  const fixture = caseFixture();
  const resume = pauseTicketingRelay(fixture.stack);
  try {
    const { approve, read } = reviewer(fixture);
    const queued = await approve();
    assert.equal(queued.status, 202);
    const { eventId } = await queued.json();
    fixture.sql(
      `UPDATE public.case_handoff_basis SET revoked_at = now() WHERE id = '${fixture.basisRef}'`,
    );
    resume();
    const result = await until(
      async () => {
        const status = await read(eventId);
        assert.equal(status.status, 200);
        return (await status.json()) as Delivery;
      },
      ({ state }) => state === "cancelled",
    );
    assert.deepEqual(result, { eventId, state: "cancelled" });
    assert.equal(
      fixtureTicketRequest(fixture.stack, "/tickets/by-event/" + eventId)
        .status,
      404,
    );
    assert.equal(
      fixture.sql(
        `SELECT sends_started FROM public.synthetic_case_deliveries WHERE event_id = '${eventId}'`,
      ),
      "0",
    );
  } finally {
    resume();
  }
});

test("persistent fixture unavailability exhausts the bounded relay attempt budget", async () => {
  const fixture = caseFixture();
  const resume = pauseTicketingRelay(fixture.stack);
  try {
    const { approve, read } = reviewer(fixture);
    const queued = await approve();
    assert.equal(queued.status, 202);
    const { eventId } = await queued.json();
    const fault = "/_fixture/tickets/by-event/" + eventId + "/acknowledgement";
    assert.equal(
      fixtureTicketRequest(fixture.stack, fault, { mode: "drop-and-hold" })
        .status,
      200,
    );
    resume();
    try {
      const failed = await until(
        async () => {
          const status = await read(eventId);
          assert.equal(status.status, 200);
          return (await status.json()) as Delivery;
        },
        ({ state }) => state === "failed",
      );
      assert.deepEqual(failed, { eventId, state: "failed" });
      assert.equal(
        fixture.sql(`
        SELECT attempts || '|' || sends_started || '|' || (next_attempt_at IS NULL)::text
        FROM public.synthetic_case_deliveries WHERE event_id = '${eventId}'
      `),
        "4|1|true",
      );
      assert.equal(
        fixtureTicketRequest(fixture.stack, "/tickets/by-event/" + eventId)
          .status,
        503,
      );
    } finally {
      assert.equal(
        fixtureTicketRequest(fixture.stack, fault, { mode: "release" }).status,
        200,
      );
    }
  } finally {
    resume();
  }
});
