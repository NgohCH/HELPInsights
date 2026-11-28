import { randomInt } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import {
  InvalidInput,
  object,
} from "../../packages/survey-runtime/definition.ts";
import { HttpError, readUniversitySessionProof } from "./sessions.ts";
import { jsonBody } from "./surveys.ts";

export const assessmentJoinPath = "/api/v1/live-assessments/join";
export const assessmentAttemptPath =
  /^\/api\/v1\/live-assessments\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/attempt$/i;

type Lobby = {
  id: string;
  mode: "formal_assessment";
  state: "lobby";
  revision: number;
  quizVersionId: string;
  pinExpiresAt: string;
};
type CreateResult =
  | { outcome: "accepted"; lobby: Lobby }
  | {
      outcome:
        "unauthorised" | "forbidden" | "conflict" | "invalid" | "pin_conflict";
    };
type AttemptResult =
  | { outcome: "accepted"; roomId: string; attemptId: string }
  | { outcome: "unauthorised" | "forbidden" | "rate_limited" };

const unauthorised = () =>
  new HttpError(
    401,
    "UNAUTHORISED",
    "A current University session is required",
  );
const forbidden = () =>
  new HttpError(403, "FORBIDDEN", "Assessment unavailable");

export function createFormalAssessment(
  pool: Pool,
  pinDigest: (pin: string) => Buffer,
) {
  async function createLobby(
    proof: Buffer,
    surveyId: string,
    quizVersionId: string,
  ) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const pin = String(randomInt(100_000_000)).padStart(8, "0");
      const {
        rows: [result],
      } = await pool.query<CreateResult>(
        "SELECT * FROM public.create_live_assessment($1, $2, $3, $4)",
        [proof, surveyId, quizVersionId, pinDigest(pin)],
      );
      switch (result.outcome) {
        case "accepted":
          return { ...result.lobby, pin };
        case "unauthorised":
          throw unauthorised();
        case "forbidden":
          throw forbidden();
        case "conflict":
          throw new HttpError(
            409,
            "CONFLICT",
            "The publication changed. Reload the saved survey before presenting.",
          );
        case "invalid":
          throw new InvalidInput(
            "Formal Assessment requires at least two unconditional published choice questions",
          );
        case "pin_conflict":
          continue;
      }
    }
    throw new HttpError(503, "UNAVAILABLE", "Could not allocate a join PIN");
  }

  async function accessAttempt(
    request: IncomingMessage,
    response: ServerResponse,
    roomId?: string,
  ) {
    const proof = readUniversitySessionProof(request);
    if (!proof || request.headers.authorization !== undefined)
      throw unauthorised();
    let pinHash: Buffer | null = null;
    if (!roomId) {
      const { pin } = object(await jsonBody(request), ["pin"]);
      if (typeof pin !== "string" || !/^[0-9]{8}$/.test(pin)) throw forbidden();
      pinHash = pinDigest(pin);
    }
    const {
      rows: [result],
    } = await pool.query<AttemptResult>(
      'SELECT outcome, room_id AS "roomId", attempt_id AS "attemptId" FROM public.access_live_assessment_attempt($1, $2, $3)',
      [proof, pinHash, roomId ?? null],
    );
    switch (result.outcome) {
      case "accepted":
        return { roomId: result.roomId, attemptId: result.attemptId };
      case "unauthorised":
        throw unauthorised();
      case "forbidden":
        throw forbidden();
      case "rate_limited":
        response.setHeader("Retry-After", "60");
        throw new HttpError(
          429,
          "RATE_LIMITED",
          "Too many join attempts. Try again shortly.",
        );
    }
  }

  return { createLobby, accessAttempt };
}
