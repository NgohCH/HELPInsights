import { randomUUID, timingSafeEqual } from "node:crypto";
import {
  accessSync,
  constants,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { isAbsolute, join } from "node:path";
import { sendJson } from "../api/application.ts";
import { casePriorities } from "../case-handoff-policy.ts";

const summaries = {
  course_materials:
    "Review a course materials concern identified in the synthetic exercise.",
  campus_facilities:
    "Review a campus facilities concern identified in the synthetic exercise.",
  service_process:
    "Review a service process concern identified in the synthetic exercise.",
} as const;
type SyntheticEvent = {
  eventId: string;
  category: keyof typeof summaries;
  priority: keyof typeof casePriorities;
  sanitisedSummary: string;
};
const statuses = ["open", "acknowledged", "resolved", "closed"] as const;
type Ticket = {
  event: SyntheticEvent;
  id: string;
  status: (typeof statuses)[number];
  revision: number;
};
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

if (process.env.NODE_ENV !== "test")
  throw new Error("Synthetic Ticketing requires the test runtime");

const host = process.env.HELPINSIGHTS_TEST_TICKETING_HOST ?? "127.0.0.1";
const port = Number(process.env.HELPINSIGHTS_TEST_TICKETING_PORT ?? "3004");
if (
  (host !== "127.0.0.1" && host !== "0.0.0.0") ||
  !Number.isInteger(port) ||
  port < 0 ||
  port > 65_535
)
  throw new Error("Invalid synthetic Ticketing listen address");

const directory = process.env.HELPINSIGHTS_TEST_TICKETING_DATA_DIR;
const relayKey = process.env.HELPINSIGHTS_TEST_TICKETING_RELAY_KEY;
const controlKey = process.env.HELPINSIGHTS_TEST_TICKETING_CONTROL_KEY;
const keyPattern = /^[0-9a-f]{64}$/;
if (
  !directory ||
  !isAbsolute(directory) ||
  !relayKey ||
  !controlKey ||
  !keyPattern.test(relayKey) ||
  !keyPattern.test(controlKey) ||
  relayKey === controlKey
)
  throw new Error("Invalid synthetic Ticketing storage or credentials");
try {
  if (!statSync(directory).isDirectory()) throw new Error();
  accessSync(directory, constants.R_OK | constants.W_OK);
} catch {
  throw new Error("Synthetic Ticketing storage is not writable");
}
const store = join(directory, "tickets.json");

function record(input: unknown): Record<string, unknown> | undefined {
  if (input && typeof input === "object" && !Array.isArray(input))
    return input as Record<string, unknown>;
}

function parseEvent(input: unknown): SyntheticEvent | undefined {
  const fields = record(input);
  if (!fields || Object.keys(fields).length !== 4) return;
  const { eventId, category, priority, sanitisedSummary } = fields;
  if (
    typeof eventId !== "string" ||
    !uuid.test(eventId) ||
    typeof category !== "string" ||
    !Object.hasOwn(summaries, category) ||
    typeof priority !== "string" ||
    !Object.hasOwn(casePriorities, priority) ||
    sanitisedSummary !== summaries[category as keyof typeof summaries]
  )
    return;
  return { eventId, category, priority, sanitisedSummary } as SyntheticEvent;
}

function loadTickets(): Ticket[] {
  try {
    const rows: unknown = JSON.parse(readFileSync(store, "utf8"));
    if (!Array.isArray(rows)) throw new Error();
    const eventIds = new Set<string>();
    const ticketIds = new Set<string>();
    return rows.map((row): Ticket => {
      const ticket = record(row);
      const event = parseEvent(ticket?.event);
      if (
        !event ||
        typeof ticket?.id !== "string" ||
        !uuid.test(ticket.id) ||
        eventIds.has(event.eventId) ||
        ticketIds.has(ticket.id) ||
        typeof ticket.revision !== "number" ||
        !Number.isInteger(ticket.revision) ||
        typeof ticket.status !== "string" ||
        statuses[ticket.revision - 1] !== ticket.status
      )
        throw new Error();
      eventIds.add(event.eventId);
      ticketIds.add(ticket.id);
      return {
        event,
        id: ticket.id,
        status: ticket.status as Ticket["status"],
        revision: ticket.revision,
      };
    });
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error("Synthetic Ticketing storage could not be read");
  }
}

let tickets = loadTickets();
const acknowledgementFaults = new Map<string, "drop" | "hold">();

function commit(next: Ticket[]) {
  const staged = store + ".next";
  writeFileSync(staged, JSON.stringify(next), { mode: 0o600 });
  renameSync(staged, store);
  tickets = next;
}

function authorised(request: IncomingMessage, key: string) {
  const expected = Buffer.from("Bearer " + key);
  const supplied = Buffer.from(request.headers.authorization ?? "");
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}

async function json(request: IncomingMessage) {
  if (
    request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !==
    "application/json"
  )
    return;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const data = Buffer.from(chunk);
    size += data.length;
    if (size > 1024) return;
    chunks.push(data);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    return;
  }
}

function receipt({ id, status, revision }: Ticket) {
  return { id, status, revision };
}

const server = createServer(
  { requestTimeout: 3000, headersTimeout: 2000 },
  async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (request.method === "GET" && request.url === "/health")
      return sendJson(response, 200, { status: "ok" });

    const control = /^\/_fixture\/tickets\/([^/]+)\/status$/.exec(
      request.url ?? "",
    );
    const acknowledgement =
      /^\/_fixture\/tickets\/by-event\/([^/]+)\/acknowledgement$/.exec(
        request.url ?? "",
      );
    if (
      !authorised(request, control || acknowledgement ? controlKey : relayKey)
    )
      return sendJson(response, 401, { code: "UNAUTHORISED" });

    try {
      if (
        request.method === "POST" &&
        acknowledgement &&
        uuid.test(acknowledgement[1])
      ) {
        const eventId = acknowledgement[1];
        const command = record(await json(request));
        const mode = command?.mode;
        if (
          !command ||
          Object.keys(command).length !== 1 ||
          (mode !== "drop-and-hold" && mode !== "release")
        )
          return sendJson(response, 400, { code: "BAD_REQUEST" });
        if (mode === "drop-and-hold") {
          if (tickets.some(({ event }) => event.eventId === eventId))
            return sendJson(response, 409, { code: "CONFLICT" });
          acknowledgementFaults.set(eventId, "drop");
        } else {
          acknowledgementFaults.delete(eventId);
        }
        return sendJson(response, 200, { mode });
      }

      if (request.method === "POST" && control && uuid.test(control[1])) {
        const command = record(await json(request));
        const next = command?.status;
        const revision = command?.expectedRevision;
        if (
          !command ||
          Object.keys(command).length !== 2 ||
          !statuses.some((status) => status === next) ||
          typeof revision !== "number" ||
          !Number.isInteger(revision) ||
          revision < 1 ||
          revision > statuses.length
        )
          return sendJson(response, 400, { code: "BAD_REQUEST" });
        const ticket = tickets.find(({ id }) => id === control[1]);
        if (!ticket) return sendJson(response, 404, { code: "NOT_FOUND" });
        const nextStatus = statuses[ticket.revision];
        if (!nextStatus || revision !== ticket.revision || nextStatus !== next)
          return sendJson(response, 409, { code: "CONFLICT" });

        const updated = {
          ...ticket,
          status: nextStatus,
          revision: revision + 1,
        };
        commit(
          tickets.map((current) =>
            current.id === updated.id ? updated : current,
          ),
        );
        return sendJson(response, 200, receipt(updated));
      }
      if (request.method === "POST" && request.url === "/tickets") {
        const event = parseEvent(await json(request));
        if (!event || request.headers["idempotency-key"] !== event.eventId)
          return sendJson(response, 400, { code: "BAD_REQUEST" });

        const existing = tickets.find(
          ({ event: stored }) => stored.eventId === event.eventId,
        );
        if (existing) {
          if (JSON.stringify(existing.event) !== JSON.stringify(event))
            return sendJson(response, 409, { code: "CONFLICT" });
          return sendJson(response, 200, receipt(existing));
        }

        const ticket: Ticket = {
          event,
          id: randomUUID(),
          status: "open",
          revision: 1,
        };
        commit([...tickets, ticket]);
        if (acknowledgementFaults.get(event.eventId) === "drop") {
          acknowledgementFaults.set(event.eventId, "hold");
          response.destroy();
          return;
        }
        return sendJson(response, 201, receipt(ticket));
      }

      const lookup = /^\/tickets\/(by-event\/)?([^/]+)$/.exec(
        request.url ?? "",
      );
      if (request.method === "GET" && lookup && uuid.test(lookup[2])) {
        const [, byEvent, key] = lookup;
        if (byEvent && acknowledgementFaults.get(key) === "hold")
          return sendJson(response, 503, { code: "UNAVAILABLE" });
        const ticket = tickets.find(
          (item) => (byEvent ? item.event.eventId : item.id) === key,
        );
        if (ticket) return sendJson(response, 200, receipt(ticket));
      }
      sendJson(response, 404, { code: "NOT_FOUND" });
    } catch {
      sendJson(response, 503, { code: "UNAVAILABLE" });
    }
  },
);

server.listen(port, host, () => {
  const listening = server.address();
  if (listening && typeof listening !== "string")
    console.log("Synthetic Ticketing listening on", listening.port);
});
