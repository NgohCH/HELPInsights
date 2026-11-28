import { createHmac, randomBytes, randomInt } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool, PoolClient } from "pg";
import {
  InvalidInput,
  object,
  parseDefinition,
  type Option,
  type Question,
  uuid,
} from "../../packages/survey-runtime/definition.ts";
import { sendJson } from "./application.ts";
import { parseClassroom } from "./live-classroom.ts";
import {
  assessmentLaunchPath,
  assessmentJoinPath,
  assessmentRoomPath,
  createFormalAssessment,
} from "./live-formal-assessment.ts";
import {
  createLiveRoomTransport,
  type LiveSnapshot,
} from "./live-quiz-transport.ts";
import {
  HttpError,
  readSessionProof,
  readUniversitySessionProof,
  withActor,
} from "./sessions.ts";
import { digest, jsonBody, writeClientError } from "./surveys.ts";

const collection = "/api/v1/live-sessions";
const roomPath =
  /^\/api\/v1\/live-sessions\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\/(socket|commands|answers|results))?$/i;
const savedLaunchPath = /^\/api\/v1\/surveys\/([^/]+)\/live-launch$/;
const denied = () => new HttpError(403, "FORBIDDEN", "Live room unavailable");
const snapshotColumns =
  'id, mode, state, revision, quiz_version_id AS "quizVersionId"';

type PublishedLiveVersion = {
  id: string;
  definition: unknown;
  conditional: boolean;
};
export type LiveLaunchPublication = {
  id: string;
  title: string;
  gameShowOptions?: Option[];
  gameShowQuestions?: LiveLaunchQuestion[];
  classroomQuestions?: ClassroomLaunchQuestion[];
};
export type LiveLaunchQuestion = Pick<
  Extract<Question, { type: "single_choice" }>,
  "code" | "title" | "options"
>;
export type ClassroomLaunchQuestion = LiveLaunchQuestion;

async function editableSurveyStatus(
  client: PoolClient,
  surveyId: string,
  lock = false,
) {
  const {
    rows: [survey],
  } = await client.query<{ status: string }>(
    `SELECT status FROM public.surveys
     WHERE id = $1 AND public.workspace_role(workspace_id) IN ('owner', 'editor')${
       lock ? " FOR SHARE" : ""
     }`,
    [surveyId],
  );
  if (!survey) throw denied();
  return survey.status;
}

async function openPublishedVersion(
  client: PoolClient,
  selection: { versionId: string } | { surveyId: string },
) {
  const current = "surveyId" in selection;
  const {
    rows: [version],
  } = await client.query<PublishedLiveVersion>(
    `SELECT v.id, v.definition, v.definition @? '$.pages[*].questions[*].visibleWhen' AS conditional
     FROM public.survey_versions v
     JOIN public.surveys s ON s.id = v.survey_id
     WHERE ${
       current
         ? `s.id = $1 AND v.id = (
       SELECT id FROM public.survey_versions WHERE survey_id = s.id ORDER BY version DESC LIMIT 1
     )`
         : "v.id = $1"
     }
       AND s.status = 'published' AND public.live_version_is_open(v.id)
       AND public.workspace_role(s.workspace_id) IN ('owner', 'editor')`,
    [current ? selection.surveyId : selection.versionId],
  );
  return version;
}

function publishedChoices(version: PublishedLiveVersion) {
  if (version.conditional)
    throw new InvalidInput(
      "Live Poll requires questions without conditional visibility",
    );
  const { pages, title } = parseDefinition(version.definition);
  const questions = pages.flatMap((page) => page.questions);
  if (
    !questions.length ||
    !questions.every((question) => question.type === "single_choice")
  )
    throw new InvalidInput("A live room needs published choice questions");
  return { title, questions };
}

function credentials(authorization: unknown) {
  const proof =
    typeof authorization === "string" &&
    /^(Bearer|Participant) ([A-Za-z0-9_-]{43})$/i.exec(authorization);
  if (!proof)
    throw new HttpError(
      401,
      "UNAUTHORISED",
      "A valid live room credential is required",
    );
  return {
    isHost: proof[1].toLowerCase() === "bearer",
    hash: digest(proof[2]),
  };
}

function browserHost(request: IncomingMessage) {
  const hash = readUniversitySessionProof(request);
  if (!hash)
    throw new HttpError(
      401,
      "UNAUTHORISED",
      "A valid live room credential is required",
    );
  return { isHost: true, hash };
}

function requestCredentials(request: IncomingMessage) {
  const authorization = request.headers.authorization;
  return authorization === undefined
    ? browserHost(request)
    : credentials(authorization);
}

function parseGameRule(value: unknown) {
  const { correctOptionCode, durationSeconds } = object(value, [
    "correctOptionCode",
    "durationSeconds",
  ]);
  if (
    typeof correctOptionCode !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(correctOptionCode) ||
    typeof durationSeconds !== "number" ||
    !Number.isInteger(durationSeconds) ||
    durationSeconds < 5 ||
    durationSeconds > 120
  )
    throw new InvalidInput(
      "Use a published option code and an answer time of 5 to 120 seconds",
    );
  return { correctOptionCode, durationSeconds };
}

type GameRule = ReturnType<typeof parseGameRule>;

function parseGameScoring(
  value: unknown,
): GameRule | { questions: Record<string, GameRule> } {
  const scoring = object(value, [
    "correctOptionCode",
    "durationSeconds",
    "questions",
  ]);
  if (!Object.hasOwn(scoring, "questions")) return parseGameRule(value);
  const { questions } = object(value, ["questions"]);
  if (
    !Array.isArray(questions) ||
    questions.length < 2 ||
    questions.length > 1000
  )
    throw new InvalidInput(
      "Set timing and a correct answer for every published question",
    );
  const entries = questions.map((question) => {
    const { questionCode, ...rule } = object(question, [
      "questionCode",
      "correctOptionCode",
      "durationSeconds",
    ]);
    if (
      typeof questionCode !== "string" ||
      !/^[a-z][a-z0-9_]{0,63}$/.test(questionCode)
    )
      throw new InvalidInput(
        "Use the published question codes in Game Show setup",
      );
    return [questionCode, parseGameRule(rule)] as const;
  });
  if (new Set(entries.map(([code]) => code)).size !== entries.length)
    throw new InvalidInput(
      "Set timing and a correct answer once per published question",
    );
  return { questions: Object.fromEntries(entries) };
}

export function createLiveQuiz(
  pool: Pool,
  pinKey: string | undefined,
  publicOrigin?: string,
  gameShowEnabled = false,
  universityOrigin?: string | null,
  classroomEnabled = false,
  formalEnabled = false,
) {
  if (!pinKey || Buffer.byteLength(pinKey) < 32)
    throw new Error(
      "LIVE_QUIZ_PIN_KEY must be at least 32 bytes when Live Quiz is enabled",
    );
  if (publicOrigin && universityOrigin && publicOrigin !== universityOrigin)
    throw new Error(
      "LIVE_QUIZ_ORIGIN must match the University browser origin",
    );
  const liveOrigin = publicOrigin ?? universityOrigin;
  if (liveOrigin) {
    const url = new URL(liveOrigin);
    if (url.protocol !== "https:" || url.origin !== liveOrigin)
      throw new Error("LIVE_QUIZ_ORIGIN must be an HTTPS origin");
  }

  const pinDigest = (pin: string) =>
    createHmac("sha256", pinKey).update(pin).digest();

  const formal = formalEnabled ? createFormalAssessment(pool, pinDigest) : null;

  function originAllowed(request: IncomingMessage) {
    const host = request.headers.host;
    const allowed =
      liveOrigin ??
      (host && /^127\.0\.0\.1:\d+$/.test(host) ? "http://" + host : null);
    return allowed !== null && request.headers.origin === allowed;
  }

  async function readSnapshot(
    executor: Pool | PoolClient,
    id: string,
    proof: ReturnType<typeof credentials>,
  ) {
    const {
      rows: [data],
    } = await executor.query<{ snapshot: LiveSnapshot | null }>(
      "SELECT public.read_live_room_snapshot($1, $2, $3, $4, $5) AS snapshot",
      [id, proof.hash, proof.isHost, gameShowEnabled, classroomEnabled],
    );
    return data.snapshot;
  }

  async function snapshot(
    id: string,
    proof: ReturnType<typeof credentials>,
  ): Promise<LiveSnapshot> {
    const current = await readSnapshot(pool, id, proof);
    if (current) return current;
    // Preserve 401 for an expired presenter credential and 403 for a foreign room.
    if (proof.isHost)
      await withActor(pool, proof.hash, async () => {
        throw denied();
      });
    throw denied();
  }

  const events = createLiveRoomTransport(
    (request) => {
      const path = request.url ?? "";
      const room =
        roomPath.exec(path) ?? (formal ? assessmentRoomPath.exec(path) : null);
      return room?.[2] === "socket" && originAllowed(request)
        ? room[1].toLowerCase()
        : undefined;
    },
    (id, message, request) => {
      if (formal && assessmentRoomPath.test(request.url ?? ""))
        return formal.socketAudience(request, id, message);
      const { authorization } = object(message, ["authorization"]);
      const proof =
        authorization === null
          ? browserHost(request)
          : credentials(authorization);
      return {
        read: () => snapshot(id, proof),
        participant: proof.isHost ? undefined : proof.hash.toString("hex"),
      };
    },
  );

  async function command(id: string, request: IncomingMessage) {
    const proof = requestCredentials(request);
    if (!proof.isHost) throw denied();
    const body = object(await jsonBody(request), [
      "command",
      "expectedRevision",
    ]);
    const revision = body.expectedRevision;
    if (
      typeof body.command !== "string" ||
      ![
        "start",
        "pause",
        "resume",
        "end",
        "archive",
        "next_question",
        "close_question",
        "show_hint",
        "reveal_explanation",
        "release_scores",
      ].includes(body.command) ||
      typeof revision !== "string" ||
      !/^[1-9][0-9]{0,9}$/.test(revision) ||
      Number(revision) > 2_147_483_647
    )
      throw new InvalidInput("Choose a valid command and revision");

    const updated = await withActor(pool, proof.hash, async (client) => {
      const releasing = body.command === "release_scores";
      const {
        rows: [outcome],
      } = await client.query<{ result: string }>(
        releasing
          ? "SELECT public.release_live_game_scores($1, $2, $3, $4) AS result"
          : "SELECT public.command_live_room($1, $2, $3, $4, $5, $6) AS result",
        [
          proof.hash,
          id,
          Number(revision),
          ...(releasing
            ? [gameShowEnabled]
            : [body.command, gameShowEnabled, classroomEnabled]),
        ],
      );
      if (outcome.result === "unauthorised")
        throw new HttpError(401, "UNAUTHORISED", "A valid session is required");
      if (outcome.result === "forbidden") throw denied();
      if (outcome.result === "conflict")
        throw new HttpError(
          409,
          "CONFLICT",
          "The live room changed or cannot perform that command",
        );
      const current = await readSnapshot(client, id, proof);
      if (!current) throw denied();
      return current;
    });
    events.update(updated.id);
    return updated;
  }

  async function vote(id: string, request: IncomingMessage) {
    const proof = credentials(request.headers.authorization);
    if (proof.isHost) throw denied();
    const key = uuid(request.headers["idempotency-key"], "Idempotency key");
    const body = object(await jsonBody(request), [
      "questionId",
      "answer",
      "openedRevision",
    ]);
    const { questionId, answer, openedRevision } = body;
    const isCode = (value: unknown) =>
      typeof value === "string" &&
      /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value);
    if (
      !isCode(questionId) ||
      !isCode(answer) ||
      typeof openedRevision !== "number" ||
      !Number.isInteger(openedRevision) ||
      openedRevision < 1 ||
      openedRevision > 2_147_483_647
    )
      throw new InvalidInput(
        "Choose a valid question, answer and opening revision",
      );

    const {
      rows: [outcome],
    } = await pool.query<{
      result: string;
      questionId: string;
      acceptedAt: Date;
    }>(
      "SELECT * FROM public.submit_live_room_answer($1, $2, $3, $4, $5, $6, $7, $8)",
      [
        id,
        proof.hash,
        questionId,
        openedRevision,
        answer,
        key,
        gameShowEnabled,
        classroomEnabled,
      ],
    );
    const { result, ...receipt } = outcome;
    if (result === "forbidden") throw denied();
    if (result === "conflict")
      throw new HttpError(
        409,
        "CONFLICT",
        "This ballot was already cast or the question changed",
      );
    if (result === "invalid")
      throw new HttpError(
        422,
        "INVALID_ANSWER",
        "Choose an option on the published question",
      );
    if (result === "accepted") events.update(id, proof.hash.toString("hex"));
    return receipt;
  }

  async function readOwnScore(id: string, request: IncomingMessage) {
    const proof = credentials(request.headers.authorization);
    if (proof.isHost) throw denied();
    const {
      rows: [score],
    } = await pool.query<{ result: string; points: number | null }>(
      "SELECT * FROM public.read_live_game_score($1, $2, $3)",
      [id, proof.hash, gameShowEnabled],
    );
    if (score.result === "forbidden") throw denied();
    if (score.result === "unreleased")
      throw new HttpError(409, "CONFLICT", "Scores have not been released");
    if (score.points === null)
      throw new HttpError(404, "NOT_FOUND", "No score was recorded");
    return { points: score.points };
  }

  async function route(
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
    requestId: string,
  ) {
    const room = roomPath.exec(path);
    const savedLaunch = savedLaunchPath.exec(path);
    const isJoin = path === collection + "/join";
    const isAssessmentJoin = formal && path === assessmentJoinPath;
    const assessment = formal && assessmentRoomPath.exec(path);
    const assessmentLaunch = formal && assessmentLaunchPath.exec(path);
    if (
      path !== collection &&
      !isJoin &&
      !isAssessmentJoin &&
      (!assessment || assessment[2] === "socket") &&
      !assessmentLaunch &&
      !savedLaunch &&
      (!room || room[2] === "socket")
    )
      return false;
    try {
      if (request.headers.origin && !originAllowed(request)) throw denied();
      const expectedMethod =
        savedLaunch ||
        assessmentLaunch ||
        (assessment &&
          (!assessment[2] ||
            assessment[2] === "attempt" ||
            assessment[2] === "host")) ||
        (room && (!room[2] || room[2] === "results"))
          ? "GET"
          : "POST";
      if (request.method !== expectedMethod) {
        response.setHeader("Allow", expectedMethod);
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Method not allowed");
      }
      if (formal && assessmentLaunch) {
        const surveyId = uuid(assessmentLaunch[1], "Survey");
        sendJson(response, 200, {
          publication: await formal.launch(request, surveyId),
        });
        return true;
      }
      if (formal && (isAssessmentJoin || assessment)) {
        const id = assessment?.[1].toLowerCase();
        const route = assessment?.[2];
        const data =
          !id || route === "attempt"
            ? await formal.accessAttempt(request, response, id)
            : route === "commands"
              ? await formal.command(request, id)
              : route === "answers"
                ? await formal.answer(request, id)
                : await formal.snapshot(
                    request,
                    id,
                    route === "host" ? "host" : null,
                  );
        if (id && (route === "commands" || route === "answers"))
          events.update(id);
        sendJson(response, 200, data);
        return true;
      }
      if (savedLaunch) {
        const proof = readSessionProof(request);
        const surveyId = uuid(savedLaunch[1], "Survey");
        const publication = await withActor(pool, proof, async (client) => {
          if ((await editableSurveyStatus(client, surveyId)) !== "published")
            return null;
          const version = await openPublishedVersion(client, { surveyId });
          if (!version) return null;
          try {
            const { title, questions } = publishedChoices(version);
            const publication: LiveLaunchPublication = {
              id: version.id,
              title,
            };
            if (gameShowEnabled && questions.length === 1)
              publication.gameShowOptions = questions[0].options;
            if (gameShowEnabled && questions.length >= 2)
              publication.gameShowQuestions = questions.map(
                ({ code, title, options }) => ({ code, title, options }),
              );
            if (
              classroomEnabled &&
              request.headers.authorization === undefined &&
              questions.length >= 2
            )
              publication.classroomQuestions = questions.map(
                ({ code, title, options }) => ({ code, title, options }),
              );
            return publication;
          } catch (error) {
            if (error instanceof InvalidInput) return null;
            throw error;
          }
        });
        sendJson(response, 200, { publication });
        return true;
      }
      if (room) {
        const id = room[1].toLowerCase();
        const body =
          room[2] === "commands"
            ? await command(id, request)
            : room[2] === "answers"
              ? await vote(id, request)
              : room[2] === "results"
                ? await readOwnScore(id, request)
                : await snapshot(id, requestCredentials(request));
        sendJson(response, 200, body);
        return true;
      }
      if (isJoin) {
        const { pin } = object(await jsonBody(request), ["pin"]);
        if (typeof pin !== "string" || !/^[0-9]{8}$/.test(pin)) throw denied();
        const budget = await pool.query(
          "SELECT public.consume_live_join_budget() AS allowed",
        );
        if (!budget.rows[0]?.allowed) {
          response.setHeader("Retry-After", "60");
          throw new HttpError(
            429,
            "RATE_LIMITED",
            "Too many join attempts. Try again shortly.",
          );
        }
        const participantToken = randomBytes(32).toString("base64url");
        const {
          rows: [joined],
        } = await pool.query(
          "SELECT * FROM public.join_live_room($1, $2, $3, $4)",
          [
            pinDigest(pin),
            digest(participantToken),
            gameShowEnabled,
            classroomEnabled,
          ],
        );
        if (!joined) throw denied();
        sendJson(response, 200, { snapshot: joined, participantToken });
        return true;
      }

      const proof = readSessionProof(request);
      const body = object(await jsonBody(request), [
        "quizVersionId",
        "surveyId",
        "mode",
        "scoring",
        "classroom",
        "assessment",
      ]);
      const quizVersionId = uuid(body.quizVersionId, "Quiz version");
      const surveyId =
        body.surveyId === undefined ? undefined : uuid(body.surveyId, "Survey");
      const mode = body.mode;
      if (mode === "formal_assessment") {
        response.setHeader("Cache-Control", "no-store");
        if (!formal || request.headers.authorization !== undefined)
          throw denied();
        if (!surveyId)
          throw new InvalidInput("Choose a saved University-only survey");
        if (body.scoring !== undefined || body.classroom !== undefined)
          throw new InvalidInput(
            "Formal Assessment accepts its own assessment choices",
          );
        sendJson(
          response,
          201,
          await formal.createLobby(
            proof,
            surveyId,
            quizVersionId,
            body.assessment,
          ),
        );
        return true;
      }
      if (
        mode !== "live_poll" &&
        mode !== "game_show" &&
        mode !== "classroom_learning"
      )
        throw new InvalidInput("Choose an available live mode");
      if (body.assessment !== undefined)
        throw new InvalidInput("Assessment rules require Formal Assessment");
      if (mode === "game_show" && !gameShowEnabled) throw denied();
      if (
        mode === "classroom_learning" &&
        (!classroomEnabled || request.headers.authorization !== undefined)
      )
        throw denied();
      const scoring =
        mode === "game_show" ? parseGameScoring(body.scoring) : undefined;
      if (mode === "live_poll" && body.scoring !== undefined)
        throw new InvalidInput("Live Poll accepts ballot choices");
      if (mode === "classroom_learning" && body.scoring !== undefined)
        throw new InvalidInput("Timed scoring is only available for Game Show");
      if (mode !== "classroom_learning" && body.classroom !== undefined)
        throw new InvalidInput("Classroom rules require Classroom Learning");
      const created = await withActor(pool, proof, async (client, actor) => {
        if (surveyId) {
          // Publishing and ordinary closure both lock the survey row before writing.
          if (
            (await editableSurveyStatus(client, surveyId, true)) !== "published"
          )
            throw denied();
          const {
            rows: [current],
          } = await client.query<{ id: string }>(
            "SELECT id FROM public.survey_versions WHERE survey_id = $1 ORDER BY version DESC LIMIT 1",
            [surveyId],
          );
          if (current?.id !== quizVersionId)
            throw new HttpError(
              409,
              "CONFLICT",
              "The publication changed. Reload the saved survey before presenting.",
            );
        }
        const version = await openPublishedVersion(client, {
          versionId: quizVersionId,
        });
        if (!version) throw denied();
        const { questions } = publishedChoices(version);
        if (scoring) {
          if ("questions" in scoring) {
            const rules = scoring.questions;
            if (
              Object.keys(rules).length !== questions.length ||
              !questions.every(
                ({ code, options }) =>
                  Object.hasOwn(rules, code) &&
                  options.some(
                    (option) => option.code === rules[code].correctOptionCode,
                  ),
              )
            )
              throw new InvalidInput(
                "Choose one correct option and duration for every published question",
              );
          } else if (questions.length !== 1) {
            throw new InvalidInput(
              "Game Show requires one published choice question",
            );
          }
        }
        if (mode === "classroom_learning" && questions.length < 2)
          throw new InvalidInput(
            "Classroom Learning requires at least two published choice questions",
          );
        const classroom =
          mode === "classroom_learning"
            ? parseClassroom(body.classroom, questions)
            : undefined;
        for (let attempt = 0; attempt < 5; attempt++) {
          const pin = String(randomInt(100_000_000)).padStart(8, "0");
          const {
            rows: [lobby],
          } = await client.query(
            `INSERT INTO public.live_sessions (quiz_version_id, host_id, mode, pin_hash)
             VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING
             RETURNING ${snapshotColumns}, pin_expires_at AS "pinExpiresAt"`,
            [quizVersionId, actor.id, mode, pinDigest(pin)],
          );
          if (!lobby) continue;
          if (scoring) {
            const {
              rows: [rule],
            } =
              "questions" in scoring
                ? await client.query<{ configured: boolean }>(
                    "SELECT public.configure_live_game_questions($1, $2, $3) AS configured",
                    [lobby.id, proof, JSON.stringify(scoring.questions)],
                  )
                : await client.query<{ configured: boolean }>(
                    "SELECT public.configure_live_game($1, $2, $3, $4) AS configured",
                    [
                      lobby.id,
                      proof,
                      scoring.correctOptionCode,
                      scoring.durationSeconds,
                    ],
                  );
            if (!rule.configured)
              throw new InvalidInput(
                "Choose an option from the published question for the private answer key",
              );
          }
          if (classroom) {
            const {
              rows: [rule],
            } = await client.query<{ configured: boolean }>(
              "SELECT public.configure_live_classroom($1, $2, $3, $4) AS configured",
              [
                lobby.id,
                proof,
                classroom.privateScoring,
                JSON.stringify(classroom.questions),
              ],
            );
            if (!rule.configured) throw denied();
          }
          return { ...lobby, pin };
        }
        throw new HttpError(
          503,
          "UNAVAILABLE",
          "Could not allocate a join PIN",
        );
      });
      sendJson(response, 201, created);
    } catch (error) {
      writeClientError(response, error, requestId);
    }
    return true;
  }

  return { route, attachSockets: events.attach };
}
