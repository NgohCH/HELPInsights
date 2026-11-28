import { generateKeyPairSync, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { localDockerContext, testDocker } from "./test-docker.ts";

const project = "helpinsights-test-" + randomBytes(6).toString("hex");
process.env.HELPINSIGHTS_TEST_REGISTRY_KEY = randomBytes(32).toString("hex");
const oauthFixture = generateKeyPairSync("rsa", { modulusLength: 2048 });
process.env.HELPINSIGHTS_TEST_OAUTH_PUBLIC_JWKS = JSON.stringify({
  keys: [
    {
      ...oauthFixture.publicKey.export({ format: "jwk" }),
      alg: "RS256",
      use: "sig",
      kid: "disposable-rsa",
    },
  ],
});
const context = localDockerContext();
let { compose, docker, baseUrl } = testDocker(context, project);
const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error("Run this script with pnpm test:stack");

mkdirSync("runtime-evidence", { recursive: true });
console.log("Disposable Compose project:", project);
try {
  console.log(compose("build"));
  console.log(
    compose(
      "up",
      "-d",
      "--no-build",
      "--wait",
      "--wait-timeout",
      "120",
      "oidc-simulator",
      "public-oidc-simulator",
    ),
  );
  const oidcPorts = new Map<string, string>();
  for (const [service, browserOriginEnv] of [
    ["oidc-simulator", "HELPINSIGHTS_TEST_OIDC_BROWSER_ORIGIN"],
    ["public-oidc-simulator", "HELPINSIGHTS_TEST_PUBLIC_OIDC_BROWSER_ORIGIN"],
  ]) {
    const port = compose("port", service, "3002").trim();
    if (!/^127\.0\.0\.1:\d+$/.test(port))
      throw new Error("Synthetic identity provider must bind to loopback");
    oidcPorts.set(service, port);
    process.env[browserOriginEnv] =
      "http://" + port.replace("127.0.0.1", "oidc.helpinsights.test");
  }
  // Keep the browser origin stable across real container restarts.
  const applicationPort = await new Promise<number>((resolve, reject) => {
    const socket = createServer();
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", () => {
      const address = socket.address();
      socket.close((error) => {
        if (error) reject(error);
        else if (!address || typeof address === "string")
          reject(new Error("Could not allocate a loopback application port"));
        else resolve(address.port);
      });
    });
  });
  process.env.HELPINSIGHTS_STACK_TEST_PORT = String(applicationPort);
  ({ compose, docker, baseUrl } = testDocker(context, project));
  console.log(
    compose(
      "up",
      "-d",
      "--no-build",
      "--no-recreate",
      "--wait",
      "--wait-timeout",
      "120",
    ),
  );
  const appOrigin = "http://127.0.0.1:" + applicationPort;
  for (const suite of ["test:integration", "test:security", "test:e2e"]) {
    if (baseUrl() !== appOrigin)
      throw new Error("Disposable application origin changed");
    for (const [service, port] of oidcPorts) {
      if (compose("port", service, "3002").trim() !== port)
        throw new Error(
          "Synthetic identity provider port changed after startup: " + service,
        );
    }
    execFileSync(process.execPath, [pnpm, suite], {
      env: {
        ...process.env,
        APP_BASE_URL: appOrigin,
        HELPINSIGHTS_TEST_CONTEXT: context,
        HELPINSIGHTS_TEST_PROJECT: project,
        ...(suite === "test:e2e" && {
          HELPINSIGHTS_TEST_OAUTH_SIGNING_JWK: JSON.stringify(
            oauthFixture.privateKey.export({ format: "jwk" }),
          ),
        }),
      },
      stdio: "inherit",
    });
  }
} finally {
  try {
    writeFileSync(
      "runtime-evidence/" + project + ".log",
      compose("logs", "--no-color", "--timestamps", "--tail", "200"),
    );
  } finally {
    console.log(
      compose("down", "--volumes", "--remove-orphans", "--rmi", "local"),
    );
    const remaining = docker([
      "volume",
      "ls",
      "--filter",
      "label=com.docker.compose.project=" + project,
      "--format",
      "{{.Name}}",
    ]);
    if (remaining.trim())
      throw new Error("Disposable volumes remain for " + project);
    console.log("Confirmed disposable Compose volume cleanup:", project);
  }
}
