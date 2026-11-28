import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";

if (
  process.env.NODE_ENV !== "test" ||
  process.env.HELPINSIGHTS_DEV_TICKETING_RELAY !== "synthetic"
)
  throw new Error("Synthetic Ticketing relay requires the test runtime");

const connectionString = process.env.DATABASE_URL;
const relayKey = process.env.HELPINSIGHTS_TEST_TICKETING_RELAY_KEY;
if (!connectionString || !relayKey || !/^[0-9a-f]{64}$/.test(relayKey))
  throw new Error("Synthetic Ticketing relay settings are incomplete");

const origin = "http://ticketing-simulator:3004";
const ticketStatuses = ["open", "acknowledged", "resolved", "closed"] as const;
type TicketReceipt = {
  id: string;
  status: (typeof ticketStatuses)[number];
  revision: number;
};
type ApprovedCaseEvent = {
  eventId: string;
  category: string;
  priority: string;
  sanitisedSummary: string;
  ticketId?: string;
};

const pool = new pg.Pool({
  connectionString,
  max: 1,
  connectionTimeoutMillis: 2_000,
  statement_timeout: 2_000,
});
pool.on("error", () =>
  console.error("Synthetic Ticketing database interrupted"),
);
const shutdown = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => shutdown.abort());

async function requestTicket(
  url: string,
  init: RequestInit = {},
): Promise<TicketReceipt | "rejected" | undefined> {
  const response = await fetch(origin + url, {
    ...init,
    headers: {
      Authorization: "Bearer " + relayKey,
      ...init.headers,
    },
    redirect: "error",
    signal: AbortSignal.any([AbortSignal.timeout(1800), shutdown.signal]),
  });
  if (response.status === 404) return undefined;
  if (!response.ok) {
    if (response.status === 400 || response.status === 409) return "rejected";
    throw new Error("Ticketing fixture is unavailable");
  }

  const receipt = (await response.json()) as Partial<TicketReceipt> | null;
  if (
    !receipt ||
    typeof receipt.id !== "string" ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(receipt.id) ||
    typeof receipt.revision !== "number" ||
    !Number.isInteger(receipt.revision) ||
    receipt.revision < 1 ||
    receipt.revision > ticketStatuses.length ||
    receipt.status !== ticketStatuses[receipt.revision - 1]
  )
    return "rejected";

  return { id: receipt.id, status: receipt.status, revision: receipt.revision };
}

async function processCase() {
  const lease = randomUUID();
  const {
    rows: [claimed],
  } = await pool.query<{ event: ApprovedCaseEvent | null }>(
    "SELECT public.claim_synthetic_case_delivery($1) AS event",
    [lease],
  );
  const event = claimed?.event;
  if (!event) return;
  const { eventId, category, priority, sanitisedSummary, ticketId } = event;
  let receipt: TicketReceipt | "rejected" | undefined;
  try {
    receipt = await requestTicket(
      ticketId ? "/tickets/" + ticketId : "/tickets/by-event/" + eventId,
    );
    if (!receipt && !ticketId) {
      const {
        rows: [permission],
      } = await pool.query<{ authorised: boolean }>(
        "SELECT public.begin_synthetic_case_send($1, $2) AS authorised",
        [eventId, lease],
      );
      if (!permission?.authorised) return;
      receipt = await requestTicket("/tickets", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": eventId,
        },
        body: JSON.stringify({ eventId, category, priority, sanitisedSummary }),
      });
    }
  } catch {
    // A failed request may still have committed in the receiver.
  }
  const observed = typeof receipt === "object" ? receipt : undefined;
  await pool.query(
    "SELECT public.finish_synthetic_case_delivery($1, $2, $3, $4, $5, $6)",
    [
      eventId,
      lease,
      observed ? "observed" : receipt === "rejected" ? "rejected" : "retry",
      observed?.id ?? null,
      observed?.status ?? null,
      observed?.revision ?? null,
    ],
  );
}

try {
  while (!shutdown.signal.aborted) {
    try {
      await processCase();
    } catch {
      console.error("Synthetic Ticketing relay cycle interrupted");
    }
    await delay(350, undefined, { signal: shutdown.signal }).catch(
      (failure) => {
        if (!shutdown.signal.aborted) throw failure;
      },
    );
  }
} finally {
  await pool.end();
}
