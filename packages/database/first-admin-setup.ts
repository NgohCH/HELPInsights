import { createHash } from "node:crypto";
import pg from "pg";

const simulatorIssuer = "http://oidc-simulator:3002";
const rehearsalDatabase = /^\/helpinsights_first_admin_[a-f0-9]{12}$/;
const disposableProject = /^helpinsights-test-[a-f0-9]{12}$/;

function databaseTarget(env: NodeJS.ProcessEnv) {
  if (
    env.NODE_ENV !== "test" ||
    env.HELPINSIGHTS_DEV_FIRST_ADMIN_SETUP !== "synthetic" ||
    !env.DATABASE_URL
  )
    return null;

  const target = new URL(env.DATABASE_URL);
  if (
    (target.protocol !== "postgresql:" && target.protocol !== "postgres:") ||
    target.search ||
    target.hash ||
    !target.username ||
    !target.password ||
    !target.port ||
    Number(target.port) === 0 ||
    !rehearsalDatabase.test(target.pathname)
  )
    return null;

  const loopback =
    target.hostname === "127.0.0.1" || target.hostname === "[::1]";
  const compose =
    target.hostname === "postgres" &&
    target.port === "5432" &&
    disposableProject.test(env.HELPINSIGHTS_TEST_PROJECT ?? "");
  return loopback || compose ? target.href : null;
}

function expectedPrincipal(args: string[]) {
  if (args.length !== 4 || args[0] !== "--issuer" || args[2] !== "--subject")
    return null;
  const [, issuer, , subject] = args;
  if (
    issuer !== simulatorIssuer ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(subject)
  )
    return null;
  return { issuer, subject };
}

async function proofHash() {
  if (process.stdin.isTTY) return null;
  process.stdin.setEncoding("utf8");
  let input = "";
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 45) return null;
  }
  const proof = input.replace(/\r?\n$/, "");
  if (proof.length !== 43 || !/^[A-Za-z0-9_-]{43}$/.test(proof)) return null;
  if (Buffer.from(proof, "base64url").toString("base64url") !== proof)
    return null;
  return createHash("sha256").update(proof).digest();
}

async function redeem() {
  const connectionString = databaseTarget(process.env);
  const principal = expectedPrincipal(process.argv.slice(2));
  if (!connectionString || !principal) return false;
  const hash = await proofHash();
  if (!hash) return false;

  const pool = new pg.Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 2_000,
    statement_timeout: 5_000,
  });
  pool.on("error", () => {});
  try {
    const { rows } = await pool.query<{ completed: boolean }>(
      "SELECT public.redeem_first_admin($1, $2, $3) AS completed",
      [principal.issuer, principal.subject, hash],
    );
    return rows[0]?.completed === true;
  } finally {
    await pool.end();
  }
}

const completed = await redeem().catch(() => false);
console.log(
  "FIRST_ADMIN_SETUP " +
    JSON.stringify({ status: completed ? "COMPLETED" : "DENIED" }),
);
if (!completed) process.exitCode = 1;
