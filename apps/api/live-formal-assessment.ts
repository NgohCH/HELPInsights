import { randomInt } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool, PoolClient } from "pg";
import { withTransaction } from "../../packages/database/transaction.ts";
import {
  InvalidInput,
  object,
  uuid,
} from "../../packages/survey-runtime/definition.ts";
import { HttpError, readUniversitySessionProof } from "./sessions.ts";
import { jsonBody } from "./surveys.ts";

export const assessmentJoinPath = "/api/v1/live-assessments/join";
export const assessmentRoomPath =
  /^\/api\/v1\/live-assessments\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\/(attempt|host|commands|answers|socket))?$/i;
export const assessmentLaunchPath =
  /^\/api\/v1\/surveys\/([^/]+)\/formal-assessment-launch$/;
type AssessmentAudience = "host" | "learner";
type Outcome =
  "accepted" | "unauthorised" | "forbidden" | "invalid" | "conflict";
type FormalSnapshot = { revision: number };

const optionCode = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const questionCode = /^[a-z][a-z0-9_]{0,63}$/;
const maxRevision = 2_147_483_647;

function code(value: unknown, pattern = optionCode): value is string {
  return typeof value === "string" && pattern.test(value);
}

function answerKey(value: unknown) {
  if (value === undefined) return null;
  const { questions } = object(value, ["questions"]);
  if (
    !Array.isArray(questions) ||
    questions.length < 2 ||
    questions.length > 1000
  )
    throw new InvalidInput(
      "Choose a correct answer for every published question",
    );
  return questions.map((choice) => {
    const { questionCode: id, correctOptionCode } = object(choice, [
      "questionCode",
      "correctOptionCode",
    ]);
    if (!code(id, questionCode) || !code(correctOptionCode))
      throw new InvalidInput("Choose a valid published correct answer");
    return { questionCode: id, correctOptionCode };
  });
}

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

function universityProof(request: IncomingMessage) {
  if (request.headers.authorization !== undefined) throw unauthorised();
  const proof = readUniversitySessionProof(request);
  if (!proof) throw unauthorised();
  return proof;
}

function requireAccepted(outcome: Outcome) {
  if (outcome === "unauthorised") throw unauthorised();
  if (outcome === "forbidden") throw forbidden();
  if (outcome === "invalid")
    throw new HttpError(
      422,
      "INVALID_ANSWER",
      "Choose a published answer option",
    );
  if (outcome === "conflict")
    throw new HttpError(
      409,
      "CONFLICT",
      "The assessment changed or cannot perform that action",
    );
}

export function createFormalAssessment(
  pool: Pool,
  pinDigest: (pin: string) => Buffer,
) {
  async function createLobby(
    proof: Buffer,
    surveyId: string,
    quizVersionId: string,
    setup: unknown,
  ) {
    const key = answerKey(setup);
    for (let attempt = 0; attempt < 5; attempt++) {
      const pin = String(randomInt(100_000_000)).padStart(8, "0");
      const {
        rows: [result],
      } = await pool.query<CreateResult>(
        "SELECT * FROM public.create_live_assessment($1, $2, $3, $4, $5)",
        [
          proof,
          surveyId,
          quizVersionId,
          pinDigest(pin),
          key && JSON.stringify(key),
        ],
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
            "Choose a correct option for every unconditional published choice question",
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
    const proof = universityProof(request);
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

  async function launch(request: IncomingMessage, surveyId: string) {
    const {
      rows: [result],
    } = await pool.query<{ outcome: Outcome; publication: unknown }>(
      "SELECT * FROM public.read_formal_assessment_launch($1, $2)",
      [universityProof(request), surveyId],
    );
    requireAccepted(result.outcome);
    return result.publication;
  }

  async function readSnapshot(
    executor: Pool | PoolClient,
    proof: Buffer,
    id: string,
    audience: AssessmentAudience | null,
  ) {
    const {
      rows: [data],
    } = await executor.query<{ outcome: Outcome; snapshot: FormalSnapshot }>(
      "SELECT * FROM public.read_formal_assessment_snapshot($1, $2, $3)",
      [proof, id, audience],
    );
    requireAccepted(data.outcome);
    return data.snapshot;
  }

  function snapshot(
    request: IncomingMessage,
    id: string,
    audience: AssessmentAudience | null = null,
  ) {
    return readSnapshot(pool, universityProof(request), id, audience);
  }

  function socketAudience(
    request: IncomingMessage,
    id: string,
    message: unknown,
  ) {
    const proof = universityProof(request);
    const { audience } = object(message, ["audience"]);
    if (audience !== "host" && audience !== "learner") throw forbidden();
    return { read: () => readSnapshot(pool, proof, id, audience) };
  }

  async function command(request: IncomingMessage, id: string) {
    const proof = universityProof(request);
    const body = object(await jsonBody(request), [
      "command",
      "expectedRevision",
    ]);
    if (
      typeof body.command !== "string" ||
      ![
        "start",
        "next_question",
        "close_question",
        "end",
        "release_results",
      ].includes(body.command) ||
      typeof body.expectedRevision !== "string" ||
      !/^[1-9][0-9]{0,9}$/.test(body.expectedRevision) ||
      Number(body.expectedRevision) > maxRevision
    )
      throw new InvalidInput("Choose a valid assessment command and revision");
    return withTransaction(pool, async (client) => {
      const {
        rows: [result],
      } = await client.query<{ outcome: Outcome }>(
        "SELECT public.command_formal_assessment($1, $2, $3, $4) AS outcome",
        [proof, id, Number(body.expectedRevision), body.command],
      );
      requireAccepted(result.outcome);
      return readSnapshot(client, proof, id, "host");
    });
  }

  async function answer(request: IncomingMessage, id: string) {
    const proof = universityProof(request);
    const key = uuid(request.headers["idempotency-key"], "Idempotency key");
    const { questionId, answer, openedRevision } = object(
      await jsonBody(request),
      ["questionId", "answer", "openedRevision"],
    );
    if (
      !code(questionId) ||
      !code(answer) ||
      typeof openedRevision !== "number" ||
      !Number.isInteger(openedRevision) ||
      openedRevision < 1 ||
      openedRevision > maxRevision
    )
      throw new InvalidInput(
        "Choose a valid question, answer and opening revision",
      );

    const {
      rows: [result],
    } = await pool.query<{ outcome: Outcome; receipt: unknown }>(
      "SELECT * FROM public.submit_formal_assessment_answer($1, $2, $3, $4, $5, $6)",
      [proof, id, questionId, openedRevision, answer, key],
    );
    requireAccepted(result.outcome);
    return result.receipt;
  }

  return {
    createLobby,
    accessAttempt,
    launch,
    snapshot,
    socketAudience,
    command,
    answer,
  };
}
