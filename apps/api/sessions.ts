import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool, PoolClient } from "pg";
import { withTransaction } from "../../packages/database/transaction.ts";
import { sendJson } from "./application.ts";
import {
  cookieValue,
  publicCreatorSessionCookie,
  universitySessionCookie,
} from "./entra-sign-in.ts";
import { universityBrowserOrigin } from "./entra-provider.ts";
import { publicCreatorBrowserOrigin } from "./public-creator-provider.ts";
import type { InstitutionalVerifier } from "./institutional-oauth.ts";

export type Actor = { id: string; displayName: string };
export type WorkspaceRole = "owner" | "editor" | "analyst" | "viewer";

export class HttpError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const unauthorized = () =>
  new HttpError(401, "UNAUTHORISED", "A valid session is required");

export function readSessionProof(
  request: IncomingMessage,
  allowUniversityCookie = true,
) {
  const credential = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(
    request.headers.authorization ?? "",
  );
  if (credential) return createHash("sha256").update(credential[1]).digest();
  if (!allowUniversityCookie || request.headers.authorization !== undefined)
    throw unauthorized();
  const proof = readUniversitySessionProof(request);
  if (!proof) throw unauthorized();
  return proof;
}

type CreatorProof =
  | { kind: "existing"; hash: Buffer }
  | { kind: "public"; hash: Buffer; issuer: string };

function readPublicCreatorProof(
  request: IncomingMessage,
): Extract<CreatorProof, { kind: "public" }> | undefined {
  const issuer = process.env.HELPINSIGHTS_PUBLIC_OIDC_ISSUER;
  if (!issuer) return undefined;
  const hash = readCookieProof(
    request,
    publicCreatorSessionCookie,
    publicCreatorBrowserOrigin(process.env, request.headers.host),
  );
  return hash ? { kind: "public", hash, issuer } : undefined;
}

export function readCreatorProof(request: IncomingMessage): CreatorProof {
  if (request.headers.authorization === undefined) {
    const proof = readPublicCreatorProof(request);
    if (proof) {
      if (hasUniversityCookie(request)) throw unauthorized();
      return proof;
    }
  }
  return { kind: "existing", hash: readSessionProof(request) };
}

function hasUniversityCookie(request: IncomingMessage) {
  return Boolean(
    universityBrowserOrigin(process.env, request.headers.host) &&
    cookieValue(request, universitySessionCookie),
  );
}

export function readUniversitySessionProof(request: IncomingMessage) {
  if (
    process.env.HELPINSIGHTS_PUBLIC_OIDC_ISSUER &&
    publicCreatorBrowserOrigin(process.env, request.headers.host) &&
    cookieValue(request, publicCreatorSessionCookie)
  )
    return undefined;
  return readCookieProof(
    request,
    universitySessionCookie,
    universityBrowserOrigin(process.env, request.headers.host),
  );
}

function readCookieProof(
  request: IncomingMessage,
  name: string,
  origin: string | null,
) {
  const cookie = origin ? cookieValue(request, name) : undefined;
  if (!cookie) return undefined;
  if (request.method !== "GET" && request.headers.origin !== origin)
    throw new HttpError(403, "FORBIDDEN", "Same-origin request required");
  return createHash("sha256").update(cookie).digest();
}

export function withActor<T>(
  pool: Pool,
  hash: Buffer,
  run: (client: PoolClient, actor: Actor) => Promise<T>,
): Promise<T> {
  return withResolvedActor(
    pool,
    'SELECT id, display_name AS "displayName" FROM public.resolve_session($1)',
    [hash],
    run,
  );
}

export function withCreatorActor<T>(
  pool: Pool,
  proof: CreatorProof,
  run: (client: PoolClient, actor: Actor) => Promise<T>,
): Promise<T> {
  if (proof.kind === "existing") return withActor(pool, proof.hash, run);
  return withResolvedActor(
    pool,
    'SELECT id, display_name AS "displayName", workspace_id AS "workspaceId" FROM public.resolve_public_creator_session($1, $2)',
    [proof.hash, proof.issuer],
    run,
  );
}

function withResolvedActor<T>(
  pool: Pool,
  query: string,
  identity: readonly unknown[],
  run: (client: PoolClient, actor: Actor) => Promise<T>,
): Promise<T> {
  return withTransaction(pool, async (client) => {
    const {
      rows: [resolved],
    } = await client.query<Actor & { workspaceId?: string }>(query, [
      ...identity,
    ]);
    if (!resolved) throw unauthorized();
    const { workspaceId, ...actor } = resolved;
    if (workspaceId)
      await client.query(
        "SELECT set_config('helpinsights.public_creator_workspace', $1, true)",
        [workspaceId],
      );
    await client.query("SELECT set_config('helpinsights.actor_id', $1, true)", [
      actor.id,
    ]);
    return run(client, actor);
  });
}

async function listWorkspaces(client: PoolClient) {
  const { rows } = await client.query(
    `SELECT w.id, w.organisation_id AS "organisationId", w.name, p.id AS "defaultRetentionPolicyId"
     FROM public.workspaces w LEFT JOIN public.retention_policies p ON p.workspace_id = w.id
     ORDER BY w.name, w.id`,
  );
  return rows.map(({ defaultRetentionPolicyId, ...row }) =>
    defaultRetentionPolicyId ? { ...row, defaultRetentionPolicyId } : row,
  );
}

export function sessionRoutes(
  pool: Pool,
  verifyInstitutional: InstitutionalVerifier | null = null,
) {
  return async (
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
    requestId: string,
  ) => {
    const browserSession = path === "/api/v1/browser-session";
    if (
      !browserSession &&
      path !== "/api/v1/me" &&
      path !== "/api/v1/workspaces"
    )
      return false;
    if (request.method !== "GET") {
      response.setHeader("Allow", "GET");
      sendJson(response, 405, {
        code: "METHOD_NOT_ALLOWED",
        message: "Method not allowed",
        requestId,
      });
      return true;
    }

    try {
      if (browserSession) {
        if (request.headers.authorization !== undefined) throw unauthorized();
        const proof = readCreatorProof(request);
        if (proof.kind === "existing") {
          const { rows } = await pool.query<{ valid: boolean }>(
            "SELECT public.is_university_browser_session($1) AS valid",
            [proof.hash],
          );
          if (!rows[0]?.valid) throw unauthorized();
        }
        const workspaces = await withCreatorActor(pool, proof, listWorkspaces);
        sendJson(response, 200, {
          kind: proof.kind === "public" ? "public" : "university",
          workspaces,
        });
        return true;
      }
      const read = async (client: PoolClient, actor: Actor) =>
        path === "/api/v1/me" ? actor : listWorkspaces(client);
      const token = /^Bearer ([A-Za-z0-9_.-]{1,8192})$/i.exec(
        request.headers.authorization ?? "",
      )?.[1];
      let data;
      if (verifyInstitutional && token?.includes(".")) {
        const principal = await verifyInstitutional(token);
        if (!principal) throw unauthorized();
        data = await withResolvedActor(
          pool,
          'SELECT id, display_name AS "displayName" FROM public.resolve_institutional_principal($1, $2)',
          [principal.issuer, principal.subject],
          read,
        );
      } else {
        data = await withCreatorActor(pool, readCreatorProof(request), read);
      }
      sendJson(response, 200, data);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      if (error.status === 401 && !browserSession)
        response.setHeader("WWW-Authenticate", 'Bearer realm="HELPInsights"');
      sendJson(response, error.status, {
        code: error.code,
        message: error.message,
        requestId,
      });
    }
    return true;
  };
}
