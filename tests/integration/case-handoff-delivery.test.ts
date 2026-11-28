import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { caseFixture } from "../fixtures/case-handoff.ts";

test("the approved reviewer can read only the queued synthetic case delivery projection", async () => {
  const fixture = caseFixture();
  const origin = fixture.stack.baseUrl();
  const key = randomUUID();
  const reviewerHeaders = {
    Authorization: "Bearer " + fixture.token,
    Connection: "close",
  };
  const approve = () =>
    fetch(origin + fixture.path, {
      method: "POST",
      headers: {
        ...reviewerHeaders,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(fixture.approval),
    });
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

  const endpoint = origin + "/api/v1/case-handoffs/" + receipt.eventId;
  const status = await fetch(endpoint, { headers: reviewerHeaders });
  assert.equal(status.status, 200, "the reviewer's delivery status route");
  assert.equal(status.headers.get("cache-control"), "no-store");
  assert.deepEqual(await status.json(), {
    eventId: receipt.eventId,
    state: "queued",
  });

  const replay = await approve();
  assert.equal(replay.status, 202);
  assert.deepEqual(await replay.json(), receipt);

  const signedOut = await fetch(endpoint, { headers: { Connection: "close" } });
  assert.equal(signedOut.status, 401);
  for (const token of [fixture.ownerToken, fixture.outsiderToken]) {
    const unrelated = await fetch(endpoint, {
      headers: { Authorization: "Bearer " + token, Connection: "close" },
    });
    assert.ok(
      unrelated.status === 403 || unrelated.status === 404,
      "only a currently appointed reviewer in the event workspace may read delivery",
    );
    assert.doesNotMatch(await unrelated.text(), new RegExp(receipt.eventId));
  }
});
