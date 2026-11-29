import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import { uuid } from "../../packages/survey-runtime/definition.ts";
import { syntheticResearchJobCrypto } from "../../packages/research/export-job-crypto.ts";
import { sendJson } from "./application.ts";
import {
  readUniversitySessionProof,
  withActor,
  HttpError,
} from "./sessions.ts";
import { writeClientError } from "./surveys.ts";

function checkOutcome(outcome: string) {
  if (outcome === "ok") return;
  if (outcome === "forbidden")
    throw new HttpError(
      403,
      "FORBIDDEN",
      "University research access is required",
    );
  if (outcome === "expired")
    throw new HttpError(410, "EXPIRED", "The study export has expired");
  if (outcome === "missing")
    throw new HttpError(404, "NOT_FOUND", "Study export not found");
  throw new Error("Unexpected research export status");
}
type JobRow = {
  outcome: string;
  status: string;
  expires_at: Date;
  sealed: Buffer | null;
};
export function researchExportJobRoutes(pool: Pool) {
  const crypto = syntheticResearchJobCrypto(process.env);
  return async (
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
    requestId: string,
  ) => {
    const route =
      /^\/api\/v1\/workspaces\/([^/]+)\/research-studies\/([^/]+)\/export-jobs(?:\/([^/]+)(?:\/download\/([^/]+))?)?$/.exec(
        path,
      );
    if (!route) return false;
    try {
      const [, workspace, study, id, signature] = route;
      const method = id ? "GET" : "POST";
      if (request.method !== method) {
        response.setHeader("Allow", method);
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Method not allowed");
      }
      const proof = readUniversitySessionProof(request);
      if (!proof)
        throw new HttpError(
          401,
          "UNAUTHORISED",
          "University sign-in is required",
        );
      if (!crypto)
        throw new HttpError(
          503,
          "UNAVAILABLE",
          "Research export jobs are unavailable",
        );
      const scope = [proof, uuid(workspace, "Workspace"), uuid(study, "Study")];
      const result = await withActor(pool, proof, async (client) => {
        if (!id) {
          const {
            rows: [{ job }],
          } = await client.query<{
            job: {
              outcome: string;
              id: string;
              status: string;
              expiresAt: string;
            };
          }>("SELECT public.study_export_queue($1,$2,$3) AS job", scope);
          checkOutcome(job.outcome);
          return {
            body: {
              id: job.id,
              status: job.status,
              expiresAt: job.expiresAt,
              downloadUrl: null,
            },
            code: 202,
          };
        }
        const jobId = uuid(id, "Export job");
        const read = async (download: boolean) =>
          (
            await client.query<JobRow>(
              "SELECT * FROM public.study_export_job_read($1,$2,$3,$4,$5)",
              [...scope, jobId, download],
            )
          ).rows[0];
        const job = await read(false);
        checkOutcome(job.outcome);
        const expiry = job.expires_at.toISOString();
        if (!signature)
          return {
            code: 200,
            body: {
              id: jobId,
              status: job.status,
              expiresAt: expiry,
              downloadUrl:
                job.status === "completed"
                  ? path + "/download/" + crypto.sign(jobId, expiry)
                  : null,
            },
          };
        if (!crypto.valid(jobId, expiry, signature))
          throw new HttpError(404, "NOT_FOUND", "Study export not found");
        if (job.status === "expired" || job.status === "invalidated")
          throw new HttpError(
            410,
            "EXPIRED",
            "The study export is no longer current",
          );
        if (job.status !== "completed")
          throw new HttpError(
            409,
            "NOT_READY",
            "The study export is not ready",
          );
        const authorised = await read(true);
        checkOutcome(authorised.outcome);
        if (!authorised.sealed)
          throw new HttpError(
            410,
            "EXPIRED",
            "The study export is no longer current",
          );
        return { code: 200, archive: crypto.open(jobId, authorised.sealed) };
      });
      if (result.archive) {
        response.writeHead(200, {
          "Content-Type": "application/zip",
          "Content-Disposition": 'attachment; filename="research-study.zip"',
          "Content-Length": result.archive.length,
        });
        response.end(result.archive);
      } else sendJson(response, result.code, result.body);
    } catch (error) {
      writeClientError(response, error, requestId);
    }
    return true;
  };
}
