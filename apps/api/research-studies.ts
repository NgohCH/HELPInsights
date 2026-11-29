import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  assignResearchArm,
  validateResearchDesign,
  validateResearchWaveAnswers,
  type ResearchAnalysisConfig,
  type ResearchDesign,
  type ResearchWaveRow,
} from "../../packages/research/analysis.ts";
import {
  InvalidInput,
  label,
  object,
  uuid,
} from "../../packages/survey-runtime/definition.ts";
import { sendJson } from "./application.ts";
import {
  HttpError,
  readUniversitySessionProof,
  withActor,
} from "./sessions.ts";
import { jsonBody, writeClientError } from "./surveys.ts";

export function syntheticStudiesEnabled(env: NodeJS.ProcessEnv) {
  return (
    env.NODE_ENV === "test" &&
    env.HELPINSIGHTS_DEV_RESEARCH_STUDIES === "synthetic"
  );
}

type Study = ResearchDesign & {
  id: string;
  title: string;
  workspaceId: string;
  waveVersionHashes: Record<string, string>;
};
function analysisConfig(study: Study): ResearchAnalysisConfig {
  const { id, arms, assignmentSeed, waves, items, scales } = study;
  return {
    studyId: id,
    studyVersion: 1,
    instrumentVersion: "1",
    scoringVersion: "1",
    arms,
    assignmentSeed,
    waves,
    items,
    scales,
  };
}

function newStudy(raw: unknown) {
  const {
    title,
    clearanceReference,
    consentVersionReference,
    instrumentRightsReference,
    retentionPolicyId,
    retentionDays,
    ...design
  } = object(raw, [
    "title",
    "clearanceReference",
    "consentVersionReference",
    "instrumentRightsReference",
    "retentionPolicyId",
    "retentionDays",
    "arms",
    "assignmentSeed",
    "waves",
    "items",
    "scales",
  ]);
  if (
    typeof retentionDays !== "number" ||
    !Number.isSafeInteger(retentionDays) ||
    retentionDays < 1
  )
    throw new InvalidInput("Retention days must be a positive whole number");
  return {
    title: label(title, "Study title", 160),
    clearanceReference: label(
      clearanceReference,
      "External clearance reference",
      120,
    ),
    retentionPolicyId: uuid(retentionPolicyId, "Retention policy"),
    ...(consentVersionReference !== undefined && {
      consentVersionReference: label(
        consentVersionReference,
        "External consent version reference",
        120,
      ),
    }),
    ...(instrumentRightsReference !== undefined && {
      instrumentRightsReference: label(
        instrumentRightsReference,
        "Instrument rights reference",
        120,
      ),
    }),
    retentionDays,
    ...validateResearchDesign(design),
  };
}

const studyCalls = {
  instrument: "study_instrument($1,$2,$3)",
  list: "study_list($1,$2)",
  create: "study_create($1,$2,$3::jsonb)",
  read: "study_read($1,$2,$3)",
  issueLink: "study_issue_link($1,$2,$3,$4,$5)",
  enroll: "study_enroll($1,$2,$3,$4)",
  record: "study_record($1,$2,$3,$4,$5,$6::jsonb)",
  withdraw: "study_withdraw($1,$2,$3,$4)",
  dispose: "study_dispose($1,$2,$3)",
  export: "study_export($1,$2,$3)",
} as const;

const studyErrors: Record<string, [number, string, string]> = {
  forbidden: [403, "FORBIDDEN", "University research tool access is required"],
  missing: [404, "NOT_FOUND", "Study not found"],
  invalid: [
    400,
    "BAD_REQUEST",
    "The study settings or wave answers are invalid for this workspace",
  ],
  expired: [410, "EXPIRED", "The study retention period has ended"],
  withdrawn: [409, "WITHDRAWN", "This participant has withdrawn"],
  conflict: [
    409,
    "CONFLICT",
    "A different observation already exists for this wave",
  ],
  held: [409, "HELD", "An active hold protects this study"],
  not_due: [409, "NOT_DUE", "The study is still within its retention period"],
  too_large: [
    422,
    "EXPORT_LIMIT",
    "The dataset exceeds the research export size limit",
  ],
};

async function call<T>(
  client: PoolClient,
  operation: keyof typeof studyCalls,
  args: unknown[],
) {
  const { rows } = await client.query<{ result: { outcome: string; data: T } }>(
    "SELECT public." + studyCalls[operation] + " AS result",
    args,
  );
  const result = rows[0].result;
  if (["ok", "accepted", "retry"].includes(result.outcome)) return result;
  if (Object.hasOwn(studyErrors, result.outcome))
    throw new HttpError(...studyErrors[result.outcome]);
  throw new Error("Unexpected research operation outcome");
}

function externalCode(value: unknown) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{32,64}$/.test(value))
    throw new InvalidInput("Supply the externally issued participant code");
  return value;
}

type Reply = { status: number; body: unknown };
export function researchStudyRoutes(pool: Pool) {
  return async (
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
    requestId: string,
  ) => {
    const instrument =
      /^\/api\/v1\/workspaces\/([^/]+)\/research-instruments\/([^/]+)$/.exec(
        path,
      );
    if (instrument) {
      try {
        if (request.method !== "GET") {
          response.setHeader("Allow", "GET");
          throw new HttpError(405, "METHOD_NOT_ALLOWED", "Method not allowed");
        }
        const proof = readUniversitySessionProof(request);
        if (!proof)
          throw new HttpError(
            401,
            "UNAUTHORISED",
            "University sign-in is required",
          );
        const scope = [
          proof,
          uuid(instrument[1], "Workspace"),
          uuid(instrument[2], "Survey version"),
        ];
        const data = await withActor(
          pool,
          proof,
          async (client) => (await call(client, "instrument", scope)).data,
        );
        sendJson(response, 200, data);
      } catch (error) {
        writeClientError(response, error, requestId);
      }
      return true;
    }
    if (
      path === "/api/v1/study-participation" ||
      path === "/api/v1/study-participation/records"
    ) {
      try {
        if (request.method !== "POST") {
          response.setHeader("Allow", "POST");
          throw new HttpError(405, "METHOD_NOT_ALLOWED", "Method not allowed");
        }
        const record = path.endsWith("/records");
        const input = object(
          await jsonBody(request),
          record ? ["link", "wave", "answers"] : ["link"],
        );
        const missing = () =>
          new HttpError(404, "NOT_FOUND", "This study link is unavailable.");
        if (
          typeof input.link !== "string" ||
          !/^[A-Za-z0-9_-]{43}$/.test(input.link)
        )
          throw missing();
        const digest = createHash("sha256").update(input.link).digest();
        if (
          record &&
          (typeof input.wave !== "number" ||
            !Number.isSafeInteger(input.wave) ||
            input.wave < 1 ||
            input.wave > 2147483647)
        )
          throw new InvalidInput("Choose a study wave");
        const { rows } = await pool.query<{
          result: { outcome: string; data: unknown };
        }>(
          record
            ? "SELECT public.study_participant_record($1,$2,$3::jsonb) AS result"
            : "SELECT public.study_participant_read($1) AS result",
          record
            ? [digest, input.wave, JSON.stringify(input.answers ?? null)]
            : [digest],
        );
        const { outcome, data } = rows[0].result;
        if (outcome === "invalid")
          throw new InvalidInput("Check the selected wave and values");
        if (outcome === "conflict")
          throw new HttpError(...studyErrors.conflict);
        if (!["ok", "accepted", "retry"].includes(outcome)) throw missing();
        sendJson(response, outcome === "accepted" ? 201 : 200, data);
      } catch (error) {
        writeClientError(response, error, requestId);
      }
      return true;
    }
    const route =
      /^\/api\/v1\/workspaces\/([^/]+)\/research-studies(?:\/([^/]+)(?:\/(participants|participant-links|records|withdrawals|export|dispose))?)?$/.exec(
        path,
      );
    if (!route) return false;
    try {
      const workspace = uuid(route[1], "Workspace");
      const studyId = route[2] ? uuid(route[2], "Study") : undefined;
      const action = route[3];
      const methods = !studyId
        ? ["GET", "POST"]
        : !action || action === "export"
          ? ["GET"]
          : ["POST"];
      if (!methods.includes(request.method ?? "")) {
        response.setHeader("Allow", methods.join(", "));
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Method not allowed");
      }
      const proof = readUniversitySessionProof(request);
      if (!proof)
        throw new HttpError(
          401,
          "UNAUTHORISED",
          "University sign-in is required",
        );
      const raw =
        request.method === "POST" && action !== "dispose"
          ? await jsonBody(request)
          : undefined;
      const reply = await withActor<Reply>(pool, proof, async (client) => {
        const scope = [proof, workspace];
        const { rows } = await client.query<{ allowed: boolean }>(
          "SELECT public.study_access($1,$2) AS allowed",
          scope,
        );
        if (!rows[0].allowed) throw new HttpError(...studyErrors.forbidden);
        if (!studyId) {
          if (request.method === "GET") {
            const { data } = await call<{ items: unknown[] }>(
              client,
              "list",
              scope,
            );
            return { status: 200, body: { studies: data.items } };
          }
          return {
            status: 201,
            body: (
              await call<Study>(client, "create", [
                ...scope,
                JSON.stringify(newStudy(raw)),
              ])
            ).data,
          };
        }
        const args = [...scope, studyId];
        if (action === "participant-links") {
          const input = object(raw, ["participantCode"]);
          const link = randomBytes(32).toString("base64url");
          await call(client, "issueLink", [
            ...args,
            externalCode(input.participantCode),
            createHash("sha256").update(link).digest(),
          ]);
          return { status: 201, body: { path: "/study/participate#" + link } };
        }
        if (action === "withdrawals") {
          const input = object(raw, ["participantCode"]);
          return {
            status: 200,
            body: (
              await call(client, "withdraw", [
                ...args,
                externalCode(input.participantCode),
              ])
            ).data,
          };
        }
        if (action === "dispose")
          return {
            status: 200,
            body: (await call(client, "dispose", args)).data,
          };
        if (action === "export") {
          const { data } = await call<{
            study: Study;
            records: ResearchWaveRow[];
          }>(client, "export", args);
          return { status: 200, body: data };
        }
        const { data: study } = await call<Study>(client, "read", args);
        if (!action) return { status: 200, body: study };
        const config = analysisConfig(study);
        const input = object(
          raw,
          action === "records"
            ? ["participantCode", "wave", "answers"]
            : ["participantCode"],
        );
        const participant = externalCode(input.participantCode);
        if (action === "participants") {
          const { data } = await call<{ participantKey: string }>(
            client,
            "enroll",
            [...args, participant],
          );
          return {
            status: 200,
            body: {
              assignedArm: assignResearchArm(config, data.participantKey),
            },
          };
        }
        if (!config.waves.some((w) => w.wave === input.wave))
          throw new InvalidInput("Choose an existing study wave");
        const answers = validateResearchWaveAnswers(config, input.answers);
        const normalized = Object.fromEntries(
          config.items.map((item) => [item.code, answers[item.code] ?? null]),
        );
        const { data, outcome } = await call<{
          participantKey: string;
          wave: number;
        }>(client, "record", [
          ...args,
          input.wave,
          participant,
          JSON.stringify(normalized),
        ]);
        return {
          status: outcome === "accepted" ? 201 : 200,
          body: {
            wave: data.wave,
            assignedArm: assignResearchArm(config, data.participantKey),
          },
        };
      });
      if (action === "export") {
        const { createResearchExport, ResearchExportLimitError } =
          await import("../../packages/research/export.ts");
        const { study, records } = reply.body as {
          study: Study;
          records: ResearchWaveRow[];
        };
        let archive: Buffer;
        try {
          archive = createResearchExport(
            analysisConfig(study),
            records,
            study.waveVersionHashes,
          );
        } catch (error) {
          if (error instanceof ResearchExportLimitError)
            throw new HttpError(...studyErrors.too_large);
          throw error;
        }
        response.writeHead(200, {
          "Content-Type": "application/zip",
          "Content-Disposition": 'attachment; filename="research-study.zip"',
          "Content-Length": archive.length,
        });
        response.end(archive);
      } else sendJson(response, reply.status, reply.body);
    } catch (error) {
      writeClientError(response, error, requestId);
    }
    return true;
  };
}
