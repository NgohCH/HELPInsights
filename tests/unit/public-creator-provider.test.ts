import assert from "node:assert/strict";
import test from "node:test";
import { publicCreatorProvider } from "../../apps/api/public-creator-provider.ts";

test("public creator sign-in is off by default and only accepts the loopback issuer in tests", () => {
  assert.equal(publicCreatorProvider({}), null);
  assert.throws(
    () =>
      publicCreatorProvider({
        HELPINSIGHTS_PUBLIC_OIDC_CLIENT_ID: "partial",
      }),
    /Incomplete public creator sign-in configuration/,
  );
  const fixture = {
    HELPINSIGHTS_PUBLIC_OIDC_ISSUER: "http://public-oidc-simulator:3002",
    HELPINSIGHTS_PUBLIC_OIDC_CLIENT_ID: "public-creator-test",
    HELPINSIGHTS_PUBLIC_OIDC_CLIENT_SECRET: "disposable",
    HELPINSIGHTS_PUBLIC_OIDC_ORIGIN: "loopback-test",
    HELPINSIGHTS_PUBLIC_OIDC_DATABASE_URL: "synthetic",
    HELPINSIGHTS_TEST_PUBLIC_OIDC_BROWSER_ORIGIN:
      "http://oidc.helpinsights.test:3002",
  };
  assert.throws(
    () => publicCreatorProvider({ ...fixture, NODE_ENV: "production" }),
    /Invalid public creator sign-in origin or endpoints/,
  );
  const provider = publicCreatorProvider({ ...fixture, NODE_ENV: "test" });
  assert.equal(provider?.issuer, "http://public-oidc-simulator:3002");
  assert.equal(provider?.appOrigin("127.0.0.1:4317"), "http://127.0.0.1:4317");
  assert.equal(provider?.appOrigin("attacker.synthetic.test"), null);
});
