import assert from "node:assert/strict";

export const universityIssuer = "http://oidc-simulator:3002";
export const publicCreatorIssuer = "http://public-oidc-simulator:3002";

export async function signedBrowserProof(
  origin: string,
  kind: "university" | "public",
  subject: string,
) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d{1,5}$/);
  const start = await fetch(origin + "/auth/" + kind + "/start", {
    redirect: "manual",
  });
  assert.equal(start.status, 303);
  const attempt = start.headers.getSetCookie()[0]?.split(";", 1)[0];
  assert.ok(attempt);
  const authorization = new URL(start.headers.get("location")!);
  assert.equal(authorization.protocol, "http:");
  assert.equal(authorization.hostname, "oidc.helpinsights.test");
  assert.equal(authorization.pathname, "/authorize");
  authorization.hostname = "127.0.0.1";
  const accountPicker = await fetch(authorization, { redirect: "manual" });
  assert.equal(accountPicker.status, 200);
  const code = /name="code" type="hidden" value="([a-f0-9]{40})"/.exec(
    await accountPicker.text(),
  )?.[1];
  assert.ok(code);
  const selection = await fetch(authorization, {
    method: "POST",
    body: new URLSearchParams({ code, subject }),
    redirect: "manual",
  });
  assert.equal(selection.status, 303);
  const callback = new URL(selection.headers.get("location")!);
  assert.equal(callback.origin, origin);
  assert.equal(callback.pathname, "/auth/" + kind + "/callback");
  const result = await fetch(callback, {
    headers: { Cookie: attempt },
    redirect: "manual",
  });
  const name =
    kind === "university"
      ? "__Host-helpinsights-session"
      : "__Host-helpinsights-public-session";
  const proof = result.headers
    .getSetCookie()
    .find((header) => header.startsWith(name + "="))
    ?.split(";", 1)[0];
  return { status: result.status, proof };
}
