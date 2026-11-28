import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { expect, test, type Browser } from "@playwright/test";
import {
  localDockerContext,
  runningTestStack,
} from "../../scripts/test-docker.ts";

const issuer = "http://oidc-simulator:3002";
const adminSubject = "approval-admin-ui";
const memberSubject = "approval-member-ui";
const adminEndpoint = "/api/v1/admin/tools/template-copy";

test("synthetic local setup grants one University administrator and survives app and PostgreSQL restart", async ({
  browser,
  launchOptions,
}) => {
  test.setTimeout(150_000);
  const stack = runningTestStack();
  const context = localDockerContext(process.env.HELPINSIGHTS_TEST_CONTEXT);
  const project = process.env.HELPINSIGHTS_TEST_PROJECT!;
  const suffix = randomBytes(6).toString("hex");
  const database = "helpinsights_first_admin_" + suffix;
  const sibling = project + "-first-admin-" + suffix;
  const postgres = (...args: string[]) =>
    stack.compose("exec", "-T", "postgres", ...args);
  const sql = (statement: string) =>
    postgres(
      "psql",
      "-XAtq",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "helpinsights",
      "-d",
      database,
      "-c",
      statement,
    ).trim();
  postgres("createdb", "-U", "helpinsights", database);
  let siblingStarted = false;

  try {
    const migrated = stack.compose(
      "run",
      "--rm",
      "--no-deps",
      "--entrypoint",
      "node",
      "migrate",
      "--input-type=module",
      "-e",
      `
      import assert from 'node:assert/strict';
      import pg from 'pg';
      import { loadMigrations, migrate } from './packages/database/migrate.ts';
      const url = new URL(process.env.DATABASE_URL);
      url.pathname = '/' + process.argv[1];
      const pool = new pg.Pool({ connectionString: url.href });
      try {
        const chain = await loadMigrations();
        const prior = chain.slice(0, 36);
        assert.equal(prior.at(-1)?.name, '036-invitation-replay-bound-proof.sql');
        assert.equal(chain[36]?.name, '037-synthetic-first-admin.sql');
        await migrate(pool, prior);
        const readLedger = async () => (await pool.query(
          'SELECT name, checksum FROM public.schema_migrations ORDER BY name'
        )).rows;
        const before = await readLedger();
        const saved = (await pool.query(
          "INSERT INTO public.organisations (name) VALUES ('Synthetic preserved organisation') RETURNING id, name"
        )).rows;
        await migrate(pool, chain);
        await migrate(pool, chain);
        assert.deepEqual((await readLedger()).slice(0, 36), before);
        assert.deepEqual((await pool.query(
          'SELECT id, name FROM public.organisations WHERE id = $1',
          [saved[0].id]
        )).rows, saved);
        assert.deepEqual((await pool.query('SELECT user_id FROM public.system_administrators')).rows, []);
        console.log('Synthetic first-admin database migrated with 036 data preserved');
      } finally {
        await pool.end();
      }
      `,
      database,
    );
    expect(migrated).toContain(
      "Synthetic first-admin database migrated with 036 data preserved",
    );

    const admin = randomUUID();
    const member = randomUUID();
    const proof = randomBytes(32).toString("base64url");
    const proofHash = createHash("sha256").update(proof).digest("hex");
    sql(`
      INSERT INTO public.users (id, display_name)
      VALUES ('${admin}', 'Synthetic first administrator'), ('${member}', 'Synthetic University peer');
      INSERT INTO public.institutional_principal_bindings (issuer, subject, user_id)
      VALUES ('${issuer}', '${adminSubject}', '${admin}'), ('${issuer}', '${memberSubject}', '${member}');
      INSERT INTO public.first_admin_setup (singleton, issuer, subject, proof_hash, expires_at)
      VALUES (true, '${issuer}', '${adminSubject}', decode('${proofHash}', 'hex'), clock_timestamp() - interval '1 second');
    `);
    expect(
      sql(`
      SELECT
        has_table_privilege('helpinsights_app', 'public.first_admin_setup', 'SELECT, INSERT, UPDATE, DELETE'),
        has_table_privilege('helpinsights_identity', 'public.first_admin_setup', 'SELECT, INSERT, UPDATE, DELETE'),
        has_function_privilege('helpinsights_app', 'public.redeem_first_admin(text, text, bytea)', 'EXECUTE'),
        has_function_privilege('helpinsights_identity', 'public.redeem_first_admin(text, text, bytea)', 'EXECUTE')
    `),
    ).toBe("f|f|f|f");

    function redeem(candidate: string, subject = adminSubject) {
      return new Promise<{ status: string; exit: number | null }>(
        (resolve, reject) => {
          const child = spawn(
            "docker",
            [
              "--context",
              context,
              "compose",
              "-f",
              "compose.yaml",
              "-f",
              "compose.test.yaml",
              "-p",
              project,
              "run",
              "--rm",
              "-T",
              "--no-deps",
              "-e",
              "NODE_ENV=test",
              "-e",
              "HELPINSIGHTS_DEV_FIRST_ADMIN_SETUP=synthetic",
              "-e",
              "HELPINSIGHTS_TEST_PROJECT=" + project,
              "-e",
              "DATABASE_URL",
              "--entrypoint",
              "node",
              "migrate",
              "packages/database/first-admin-setup.ts",
              "--issuer",
              issuer,
              "--subject",
              subject,
            ],
            {
              env: {
                ...process.env,
                DATABASE_URL:
                  "postgresql://helpinsights:helpinsights_local_fixture@postgres:5432/" +
                  database,
              },
              stdio: ["pipe", "pipe", "pipe"],
            },
          );
          const timer = setTimeout(() => {
            child.kill();
            reject(new Error("First-admin CLI timed out"));
          }, 20_000);
          let stdout = "";
          let stderr = "";
          child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
            stdout += chunk;
          });
          child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
            stderr += chunk;
          });
          child.stdin.on("error", (failure: NodeJS.ErrnoException) => {
            if (failure.code !== "EPIPE") reject(failure);
          });
          child.once("error", (failure) => {
            clearTimeout(timer);
            reject(failure);
          });
          child.once("close", (exit) => {
            clearTimeout(timer);
            try {
              const leaks = [
                candidate,
                proof,
                proofHash,
                issuer,
                adminSubject,
                memberSubject,
                admin,
                member,
              ].some((value) => (stdout + stderr).includes(value));
              expect(
                leaks,
                "first-admin process output must redact credentials and principals",
              ).toBe(false);
              const receipt = stdout.match(
                /^FIRST_ADMIN_SETUP (\{"status":"[A-Z_]+"\})\r?$/m,
              );
              expect(!!receipt, "expected a redacted first-admin receipt").toBe(
                true,
              );
              resolve({ status: JSON.parse(receipt![1]).status, exit });
            } catch (failure) {
              reject(failure);
            }
          });
          child.stdin.end(candidate + "\n");
        },
      );
    }

    const unchanged = () =>
      expect(
        sql(`
      SELECT (SELECT count(*) FROM public.system_administrators), completed_at IS NULL, completed_user_id IS NULL,
        encode(proof_hash, 'hex') = '${proofHash}'
      FROM public.first_admin_setup WHERE singleton
    `),
      ).toBe("0|t|t|t");
    const denied = { status: "DENIED", exit: 1 };
    expect(await redeem(proof)).toEqual(denied);
    unchanged();
    sql(
      "UPDATE public.first_admin_setup SET expires_at = clock_timestamp() + interval '4 minutes' WHERE singleton",
    );
    expect(await redeem(randomBytes(32).toString("base64url"))).toEqual(denied);
    expect(await redeem(proof, memberSubject)).toEqual(denied);
    unchanged();

    sql(
      "INSERT INTO public.system_administrators (user_id) VALUES ('" +
        member +
        "')",
    );
    expect(await redeem(proof)).toEqual(denied);
    expect(sql("SELECT user_id FROM public.system_administrators")).toBe(
      member,
    );
    sql(
      "DELETE FROM public.system_administrators WHERE user_id = '" +
        member +
        "'",
    );
    unchanged();

    sql(`
      CREATE FUNCTION public.fail_first_admin_fixture() RETURNS trigger LANGUAGE plpgsql AS $fault$
      BEGIN RAISE EXCEPTION 'synthetic first-admin write fault'; END
      $fault$;
      CREATE TRIGGER fail_first_admin_fixture AFTER UPDATE ON public.first_admin_setup
        FOR EACH ROW EXECUTE FUNCTION public.fail_first_admin_fixture();
    `);
    try {
      expect(await redeem(proof)).toEqual(denied);
      unchanged();
    } finally {
      sql(
        "DROP TRIGGER fail_first_admin_fixture ON public.first_admin_setup; DROP FUNCTION public.fail_first_admin_fixture()",
      );
    }

    const concurrent = await Promise.all([redeem(proof), redeem(proof)]);
    expect(concurrent.map(({ status }) => status).sort()).toEqual([
      "COMPLETED",
      "DENIED",
    ]);
    expect(concurrent.map(({ exit }) => exit).sort()).toEqual([0, 1]);
    const authority = () =>
      sql(`
      SELECT (SELECT string_agg(user_id::text, ',' ORDER BY user_id) FROM public.system_administrators),
        completed_user_id, completed_at IS NOT NULL, proof_hash IS NULL,
        (SELECT count(*) FROM public.workspace_memberships), (SELECT count(*) FROM public.platform_operations_memberships)
      FROM public.first_admin_setup WHERE singleton
    `);
    expect(authority()).toBe(admin + "|" + admin + "|t|t|0|0");
    const marker = sql(
      "SELECT to_jsonb(s) FROM public.first_admin_setup s WHERE singleton",
    );
    expect(await redeem(proof)).toEqual(denied);
    expect(
      sql("SELECT to_jsonb(s) FROM public.first_admin_setup s WHERE singleton"),
    ).toBe(marker);

    const port = await new Promise<number>((resolve, reject) => {
      const listener = createServer();
      listener.once("error", reject);
      listener.listen(0, "127.0.0.1", () => {
        const address = listener.address();
        listener.close((error) => {
          if (error) reject(error);
          else if (!address || typeof address === "string")
            reject(new Error("Missing loopback port"));
          else resolve(address.port);
        });
      });
    });
    const publishedPort = "127.0.0.1:" + port;
    const appDsn =
      "postgresql://helpinsights_runtime:helpinsights_runtime_fixture@postgres:5432/" +
      database;
    const identityDsn =
      "postgresql://helpinsights_identity_login:helpinsights_identity_fixture@postgres:5432/" +
      database;
    stack.compose(
      "run",
      "--detach",
      "--no-deps",
      "--name",
      sibling,
      "--publish",
      publishedPort + ":3000",
      "-e",
      "DATABASE_URL=" + appDsn,
      "-e",
      "HELPINSIGHTS_ENTRA_DATABASE_URL=" + identityDsn,
      "-e",
      "HELPINSIGHTS_PUBLIC_OIDC_DATABASE_URL=" + identityDsn,
      "app",
    );
    siblingStarted = true;
    const binding = stack.docker(["port", sibling, "3000/tcp"]).trim();
    expect(binding).toBe(publishedPort);
    const base = "http://" + binding;

    async function ready() {
      await expect
        .poll(
          async () =>
            (
              await fetch(base + "/api/v1/health/ready", {
                signal: AbortSignal.timeout(2_000),
              }).catch(() => null)
            )?.status,
          { timeout: 25_000 },
        )
        .toBe(200);
    }
    await ready();
    const checkUniversity = async (
      target: Browser,
      subject: string,
      expected: 200 | 403,
    ) => {
      const context = await target.newContext({ baseURL: base });
      try {
        const page = await context.newPage();
        const [bundle] = await Promise.all([
          page.waitForResponse(base + "/assets/main.js", { timeout: 10_000 }),
          page.goto("/admin/settings"),
        ]);
        expect(bundle.status()).toBe(200);
        expect(bundle.headers()["content-type"]).toContain("javascript");
        expect((await bundle.body()).length).toBeGreaterThan(0);
        const signIn = page.getByRole("link", {
          name: "Sign in with University account",
        });
        await expect(signIn).toBeVisible();
        await signIn.click();
        await expect(page).toHaveTitle("Synthetic University");
        await page.getByRole("button", { name: subject, exact: true }).click();
        await expect(page).toHaveURL(/\/admin\/settings$/);
        expect((await page.request.get(adminEndpoint)).status()).toBe(expected);
        if (expected === 200) {
          await expect(page.getByLabel("Tool availability")).toBeVisible();
          const workspaces = await page.request.get("/api/v1/workspaces");
          expect(workspaces.status()).toBe(200);
          expect(await workspaces.json()).toEqual([]);
        } else {
          await expect(page.getByRole("alert")).toHaveText(
            "System administrator access is required",
          );
        }
      } finally {
        await context.close();
      }
    };
    await checkUniversity(browser, adminSubject, 200);
    await checkUniversity(browser, memberSubject, 403);
    stack.compose("restart", "postgres");
    stack.compose("up", "-d", "--wait", "--no-recreate", "postgres");
    stack.docker(["restart", sibling]);
    await ready();
    expect(authority()).toBe(admin + "|" + admin + "|t|t|0|0");
    expect(
      sql("SELECT to_jsonb(s) FROM public.first_admin_setup s WHERE singleton"),
    ).toBe(marker);
    expect(await redeem(proof)).toEqual(denied);
    // Start Chromium after the restart and the setup probe have finished changing the Docker network.
    const recoveredBrowser = await browser.browserType().launch(launchOptions);
    try {
      await checkUniversity(recoveredBrowser, adminSubject, 200);
      await checkUniversity(recoveredBrowser, memberSubject, 403);
    } finally {
      await recoveredBrowser.close();
    }
  } finally {
    try {
      if (siblingStarted) stack.docker(["rm", "--force", sibling]);
    } finally {
      postgres("dropdb", "-U", "helpinsights", database);
    }
  }
});
