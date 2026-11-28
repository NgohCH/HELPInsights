import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import {
  InvalidInput,
  object,
  uuid,
} from "../../packages/survey-runtime/definition.ts";
import { sendJson } from "./application.ts";
import { HttpError, readUniversitySessionProof } from "./sessions.ts";
import { jsonBody, writeClientError } from "./surveys.ts";

type Decision = {
  outcome:
    "approved" | "revoked" | "forbidden" | "invalid" | "conflict" | "missing";
  approval: object | null;
};
const forbidden = () =>
  new HttpError(403, "FORBIDDEN", "System administrator access is required");

export function publicCreatorApprovalRoutes(pool: Pool, issuer: string) {
  return async (
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
    requestId: string,
  ) => {
    if (path !== "/api/v1/admin/public-creator-approvals") return false;

    try {
      if (request.method !== "GET" && request.method !== "POST") {
        response.setHeader("Allow", "GET, POST");
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Method not allowed");
      }
      const proof = readUniversitySessionProof(request);
      if (!proof)
        throw new HttpError(
          401,
          "UNAUTHORISED",
          "University sign-in is required",
        );
      if (request.method === "GET") {
        const {
          rows: [result],
        } = await pool.query<{ approvals: object[] | null }>(
          "SELECT public.read_public_creator_approvals($1, $2) AS approvals",
          [proof, issuer],
        );
        if (!result?.approvals) throw forbidden();
        sendJson(response, 200, { issuer, approvals: result.approvals });
        return true;
      }

      const input = object(await jsonBody(request), [
        "action",
        "subject",
        "userId",
        "workspaceId",
        "approvalId",
      ]);
      let decision: Decision | undefined;
      if (input.action === "approve" && Object.keys(input).length === 4) {
        if (
          typeof input.subject !== "string" ||
          !/^[\x21-\x7e]{1,255}$/.test(input.subject)
        )
          throw new InvalidInput(
            "Enter the provider subject exactly as issued",
          );
        const { rows } = await pool.query<Decision>(
          "SELECT outcome, approval FROM public.approve_public_creator($1, $2, $3, $4, $5)",
          [
            proof,
            issuer,
            input.subject,
            uuid(input.userId, "Local user"),
            uuid(input.workspaceId, "Workspace"),
          ],
        );
        decision = rows[0];
      } else if (input.action === "revoke" && Object.keys(input).length === 2) {
        const { rows } = await pool.query<Decision>(
          "SELECT outcome, approval FROM public.revoke_public_creator_approval($1, $2, $3)",
          [proof, issuer, uuid(input.approvalId, "Approval")],
        );
        decision = rows[0];
      } else {
        throw new InvalidInput("Choose a valid approval or revocation");
      }

      if (decision?.outcome === "forbidden") throw forbidden();
      if (decision?.outcome === "invalid")
        throw new InvalidInput(
          "Choose an existing owner or editor in that workspace",
        );
      if (decision?.outcome === "conflict")
        throw new HttpError(
          409,
          "CONFLICT",
          "This public creator already has an active approval",
        );
      if (decision?.outcome === "missing")
        throw new HttpError(
          404,
          "NOT_FOUND",
          "Public creator approval not found",
        );
      if (!decision?.approval)
        throw new Error("Missing public creator approval decision");
      sendJson(response, decision.outcome === "approved" ? 201 : 200, {
        approval: decision.approval,
      });
    } catch (error) {
      writeClientError(response, error, requestId);
    }
    return true;
  };
}
