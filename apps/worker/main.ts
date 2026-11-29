import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { syntheticResearchJobCrypto } from "../../packages/research/export-job-crypto.ts";
import { processResearchExport } from "./research-export.ts";
import { withTransaction } from "../../packages/database/transaction.ts";
import {
  createExport,
  type ExportSource,
} from "../../packages/survey-runtime/export.ts";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required");
const pool = new pg.Pool({
  connectionString,
  max: 1,
  connectionTimeoutMillis: 2_000,
  statement_timeout: 10_000,
});
const recordIncidents = process.env.HELPINSIGHTS_EXPORT_INCIDENTS === "1";
const researchJobCrypto = syntheticResearchJobCrypto(process.env);
const syntheticStudyRetention =
  process.env.NODE_ENV === "test" &&
  process.env.HELPINSIGHTS_DEV_RESEARCH_RETENTION === "synthetic";
const studyRetentionInterval = 5_000;
const readyFile = "/tmp/helpinsights-export-worker.ready";
const retentionQueues = [
  { name: "disposal", query: "SELECT public.study_dispose_next_expired()" },
  {
    name: "withdrawal purge",
    query: "SELECT public.study_purge_next_withdrawn()",
  },
] as const;
const failedRetentionQueues = new Set<string>();
let researchExportsUnavailable = false;
const regularPollDelay = 300;
const maxPollDelay = 2_400;
const transportCodes = new Set([
  "08000",
  "08001",
  "08003",
  "08006",
  "57P01",
  "57P02",
  "57P03",
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
]);
const transportMessages = new Set([
  "Connection terminated unexpectedly",
  "Connection terminated due to connection timeout",
]);
let pendingEpisode: { id: string; detectedAt: Date } | undefined;

function isTransportFailure(error: unknown) {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  return code === undefined
    ? transportMessages.has(error.message)
    : transportCodes.has(code);
}

function observeTransportFailure(error: unknown) {
  if (recordIncidents && isTransportFailure(error)) {
    pendingEpisode ??= { id: randomUUID(), detectedAt: new Date() };
  }
}

pool.on("error", (error) => {
  observeTransportFailure(error);
  console.error("Export worker connection interrupted");
});

const shutdown = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => shutdown.abort());
}

function processExport() {
  return withTransaction(pool, async (client) => {
    await client.query(`
      WITH expired AS (
        SELECT id FROM public.export_jobs WHERE status = 'completed' AND expires_at <= now()
        ORDER BY expires_at LIMIT 25 FOR UPDATE SKIP LOCKED
      )
      UPDATE public.export_jobs j SET status = 'expired', archive = NULL
      FROM expired WHERE j.id = expired.id
    `);
    const {
      rows: [job],
    } = await client.query<{ id: string }>(`
      SELECT id FROM public.export_jobs WHERE status = 'queued' AND next_attempt_at <= now()
      ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
    `);
    if (job) {
      await client.query("SAVEPOINT process_job");
      try {
        const {
          rows: [source],
        } = await client.query<ExportSource>(
          "SELECT * FROM public.export_source($1)",
          [job.id],
        );
        let archive: Buffer | null = null;
        if (source && !source.over_limit) {
          try {
            archive = createExport(source, new Date());
          } catch {
            console.error("Export archive could not be generated");
          }
        }
        if (!archive) {
          await client.query(
            "UPDATE public.export_jobs SET status = 'failed' WHERE id = $1",
            [job.id],
          );
        } else {
          await client.query(
            `
          UPDATE public.export_jobs SET status = 'completed', archive = $2,
          expires_at = clock_timestamp() + interval '15 minutes' WHERE id = $1
        `,
            [job.id, archive],
          );
        }
      } catch (error) {
        // Transport failures abort the transaction without charging a job attempt.
        if (isTransportFailure(error)) throw error;
        await client.query("ROLLBACK TO SAVEPOINT process_job");
        await client.query(
          `
          UPDATE public.export_jobs SET attempts = attempts + 1,
          status = CASE WHEN attempts >= 2 THEN 'failed' ELSE 'queued' END,
          next_attempt_at = clock_timestamp() + make_interval(secs => attempts + 1)
          WHERE id = $1
        `,
          [job.id],
        );
        const state = (error as { code?: unknown })?.code;
        console.error(
          "Export job could not complete",
          typeof state === "string" && /^[A-Z0-9]{5}$/.test(state)
            ? state
            : "internal",
        );
      }
    }
  });
}

async function processStudyRetention() {
  for (const { name, query } of retentionQueues) {
    try {
      // Independent autocommit transactions release each queue's locks before the next batch.
      await pool.query(query);
    } catch (error) {
      if (isTransportFailure(error)) throw error;
      if (!failedRetentionQueues.has(name)) {
        failedRetentionQueues.add(name);
        console.error("Study retention " + name + " failed");
      }
      await rm(readyFile, { force: true });
      continue;
    }
    if (failedRetentionQueues.delete(name))
      console.info("Study retention " + name + " recovered");
  }
}

try {
  let pollDelay = regularPollDelay;
  let nextStudyRetention = 0;
  while (!shutdown.signal.aborted) {
    try {
      await processExport();
      if (researchJobCrypto) {
        try {
          await processResearchExport(pool, researchJobCrypto);
          if (researchExportsUnavailable)
            console.info("Research export queue recovered");
          researchExportsUnavailable = false;
        } catch (error) {
          if (isTransportFailure(error)) throw error;
          if (!researchExportsUnavailable)
            console.error("Research export queue unavailable");
          researchExportsUnavailable = true;
          await rm(readyFile, { force: true });
        }
      }
      if (syntheticStudyRetention && Date.now() >= nextStudyRetention) {
        nextStudyRetention = Date.now() + studyRetentionInterval;
        await processStudyRetention();
      }
      if (!failedRetentionQueues.size && !researchExportsUnavailable)
        await writeFile(readyFile, String(Date.now()));
      // Retain the episode until the recording transaction commits.
      const episode = pendingEpisode;
      if (episode && !shutdown.signal.aborted) {
        await withTransaction(pool, (client) =>
          client.query("SELECT public.record_export_worker_recovery($1, $2)", [
            episode.id,
            episode.detectedAt,
          ]),
        );
        pendingEpisode = undefined;
      }
      pollDelay = regularPollDelay;
    } catch (error) {
      observeTransportFailure(error);
      console.error("Export worker could not finish a polling cycle");
      pollDelay = pendingEpisode
        ? Math.min(pollDelay * 2, maxPollDelay)
        : regularPollDelay;
    }
    await delay(pollDelay, undefined, { signal: shutdown.signal }).catch(
      (error) => {
        if (!shutdown.signal.aborted) throw error;
      },
    );
  }
} finally {
  await pool.end();
}
