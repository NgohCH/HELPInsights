import { createHmac } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import { parseAnswers } from "../../packages/survey-runtime/answers.ts";
import {
  InvalidInput,
  object,
  type SurveyDefinition,
  uuid,
} from "../../packages/survey-runtime/definition.ts";
import { sendJson } from "./application.ts";
import { HttpError } from "./sessions.ts";
import { digest, jsonBody, tokenPattern, writeClientError } from "./surveys.ts";

type PublishedInvitation = { id: string; definition: SurveyDefinition };
type Receipt = {
  outcome: "accepted" | "retry" | "closed" | "conflict";
  receiptId: string;
  acceptedAt: Date;
};

export function syntheticInvitationLinksEnabled(env: NodeJS.ProcessEnv) {
  return (
    env.NODE_ENV === "test" &&
    env.HELPINSIGHTS_SYNTHETIC_INVITATION_LINKS === "1"
  );
}

const missing = () => new HttpError(404, "NOT_FOUND", "Survey not found");

export function surveyInvitationRoutes(pool: Pool) {
  // Process-local synthetic traffic bound. No state per source or guessed token.
  const limit = 200;
  const windowMs = 10_000;
  let windowEnds = 0;
  let requests = 0;

  return async (
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
    requestId: string,
  ) => {
    const base = "/api/v1/public/invitation";
    const submitting = path === base + "/responses";
    if (path !== base && !submitting) return false;
    try {
      const allowed = submitting ? "POST" : "GET";
      if (request.method !== allowed) {
        response.setHeader("Allow", allowed);
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Method not allowed");
      }
      const now = performance.now();
      if (now >= windowEnds) {
        windowEnds = now + windowMs;
        requests = 0;
      }
      if (requests >= limit) {
        response.setHeader("Retry-After", Math.ceil((windowEnds - now) / 1000));
        throw new HttpError(429, "RATE_LIMITED", "Try again shortly");
      }
      requests++;

      const token = request.headers["x-survey-invitation"];
      if (typeof token !== "string" || !tokenPattern.test(token))
        throw missing();
      const tokenHash = digest(token);
      let retryKeyHash = null;
      let replayVerifier = null;
      if (submitting) {
        const key = request.headers["idempotency-key"];
        if (typeof key !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(key))
          throw new InvalidInput("Provide a valid Idempotency-Key header");
        retryKeyHash = digest(key);
        replayVerifier = createHmac("sha256", token)
          .update("HELPInsights survey invitation receipt v1\0")
          .update(key)
          .digest();
      }

      const {
        rows: [link],
      } = await pool.query<PublishedInvitation>(
        "SELECT id, definition FROM public.resolve_bound_survey_invitation($1, $2)",
        [tokenHash, replayVerifier],
      );
      if (!link) throw missing();
      if (!submitting) {
        sendJson(response, 200, {
          surveyVersionId: link.id,
          definition: link.definition,
        });
        return true;
      }

      const body = object(await jsonBody(request), [
        "surveyVersionId",
        "answers",
      ]);
      const version = uuid(body.surveyVersionId, "Survey version");
      if (version !== link.id)
        throw new InvalidInput("Survey version does not match the invitation");
      const answers = JSON.stringify(
        parseAnswers(link.definition, body.answers),
      );
      const {
        rows: [receipt],
      } = await pool.query<Receipt>(
        `SELECT outcome, receipt_id AS "receiptId", accepted_at AS "acceptedAt"
         FROM public.accept_bound_survey_invitation($1, $2, $3, $4, $5, $6)`,
        [
          tokenHash,
          version,
          retryKeyHash,
          digest(answers),
          answers,
          replayVerifier,
        ],
      );
      if (receipt.outcome === "closed") throw missing();
      if (receipt.outcome === "conflict")
        throw new HttpError(
          409,
          "CONFLICT",
          "This submission key was already used",
        );
      sendJson(response, receipt.outcome === "accepted" ? 201 : 200, {
        receiptId: receipt.receiptId,
        acceptedAt: receipt.acceptedAt,
      });
    } catch (error) {
      writeClientError(response, error, requestId);
    }
    return true;
  };
}
