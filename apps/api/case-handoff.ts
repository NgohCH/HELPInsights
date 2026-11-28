import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import {
  InvalidInput,
  object,
  uuid,
} from "../../packages/survey-runtime/definition.ts";
import { caseCategories, casePriorities } from "../case-handoff-policy.ts";
import { sendJson } from "./application.ts";
import { HttpError, readSessionProof, withActor } from "./sessions.ts";
import { jsonBody, writeClientError } from "./surveys.ts";

export function syntheticCaseHandoffEnabled(env: NodeJS.ProcessEnv) {
  return (
    env.NODE_ENV === "test" && env.HELPINSIGHTS_DEV_CASE_HANDOFF === "synthetic"
  );
}

export function caseHandoffRoutes(pool: Pool, deliveryEnabled = false) {
  return async (
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
    requestId: string,
  ) => {
    const route =
      /^\/api\/v1\/surveys\/([^/]+)\/versions\/([^/]+)\/case-handoffs$/.exec(
        path,
      );
    const delivery =
      deliveryEnabled && /^\/api\/v1\/case-handoffs\/([^/]+)$/.exec(path);
    if (!route && !delivery) return false;
    const method = delivery ? "GET" : "POST";
    if (request.method !== method) {
      response.setHeader("Allow", method);
      sendJson(response, 405, {
        code: "METHOD_NOT_ALLOWED",
        message: "Method not allowed",
        requestId,
      });
      return true;
    }

    try {
      const proof = readSessionProof(request, false);
      if (delivery) {
        const eventId = uuid(delivery[1], "Case handoff event");
        const projection = await withActor(pool, proof, async (client) => {
          const { rows } = await client.query(
            "SELECT public.read_synthetic_case_delivery($1) AS delivery",
            [eventId],
          );
          return rows[0]?.delivery;
        });
        if (!projection)
          throw new HttpError(404, "NOT_FOUND", "Case delivery not found");
        sendJson(response, 200, projection);
        return true;
      }
      if (!route) return false;
      const survey = uuid(route[1], "Survey");
      const version = uuid(route[2], "Survey version");
      const key = uuid(request.headers["idempotency-key"], "Idempotency key");
      const { reviewDecision, consentOrLawfulBasisRef, category, priority } =
        object(await jsonBody(request), [
          "reviewDecision",
          "consentOrLawfulBasisRef",
          "category",
          "priority",
        ]);
      if (reviewDecision !== "approved")
        throw new InvalidInput("Explicit approval is required");
      if (
        typeof category !== "string" ||
        !Object.hasOwn(caseCategories, category)
      )
        throw new InvalidInput("Select a supported category");
      if (
        typeof priority !== "string" ||
        !Object.hasOwn(casePriorities, priority)
      )
        throw new InvalidInput("Select a supported priority");
      const basis = uuid(consentOrLawfulBasisRef, "Synthetic basis reference");

      const receipt = await withActor(pool, proof, async (client) => {
        if (deliveryEnabled)
          await client.query(
            "SELECT set_config('helpinsights.synthetic_ticketing_relay', 'on', true)",
          );
        const {
          rows: [record],
        } = await client.query(
          "SELECT outcome, receipt FROM public.queue_synthetic_case_handoff($1, $2, $3, $4, $5, $6, $7)",
          [
            survey,
            version,
            basis,
            key,
            category,
            priority,
            reviewDecision === "approved",
          ],
        );
        switch (record.outcome) {
          case "not_found":
            throw new HttpError(404, "NOT_FOUND", "Survey version not found");
          case "forbidden":
            throw new HttpError(
              403,
              "FORBIDDEN",
              "Case approval is required in this workspace",
            );
          case "basis_required":
            throw new HttpError(
              403,
              "BASIS_REQUIRED",
              "An active synthetic basis is required for this version",
            );
          case "invalid":
            throw new InvalidInput("Invalid case approval");
          case "conflict":
            throw new HttpError(
              409,
              "CONFLICT",
              "The idempotency key already has different approval details",
            );
          case "queued":
            return record.receipt;
          default:
            throw new Error("Unexpected case handoff outcome");
        }
      });
      sendJson(response, 202, receipt);
    } catch (error) {
      writeClientError(response, error, requestId);
    }
    return true;
  };
}
