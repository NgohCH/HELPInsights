import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { unzipSync } from "fflate";
import { registryFixture } from "../fixtures/registry.ts";

async function assertPublicProvider(page: Page) {
  const start = await page.request.get("/auth/public/start", {
    maxRedirects: 0,
  });
  expect(start.status()).toBe(303);
  const authorization = new URL(start.headers().location);
  expect(authorization.pathname).toBe("/authorize");
  expect(authorization.searchParams.get("redirect_uri")).toBe(
    new URL("/auth/public/callback", start.url()).href,
  );
  expect(authorization.searchParams.get("nonce")).toMatch(
    /^[A-Za-z0-9_-]{43}$/,
  );
  expect(authorization.searchParams.get("state")).toMatch(
    /^[A-Za-z0-9_-]{43}$/,
  );
  expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
}

const publicCookie = "__Host-helpinsights-public-session";
const universityCookie = "__Host-helpinsights-session";
const publicIssuer = "http://public-oidc-simulator:3002";
const sessionPath = "/api/v1/browser-session";

let cleanup: (() => void) | undefined;
test.afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

function approvedCreator() {
  const fixture = registryFixture();
  const creator = fixture.sql(
    "SELECT user_id FROM public.workspace_memberships WHERE workspace_id = '" +
      fixture.workspace +
      "'",
  );
  const approval =
    "INSERT INTO public.public_creator_approvals (issuer, subject, user_id, workspace_id, approved_by) VALUES ('" +
    publicIssuer +
    "', 'public-approved', '" +
    creator +
    "', '" +
    fixture.workspace +
    "', '" +
    creator +
    "')";
  fixture.sql(
    [
      "INSERT INTO public.system_administrators (user_id) VALUES ('" +
        creator +
        "')",
      "INSERT INTO public.platform_operations_memberships (user_id, role) VALUES ('" +
        creator +
        "', 'viewer')",
      "INSERT INTO public.workspace_memberships (workspace_id, user_id, role) VALUES ('" +
        fixture.outside +
        "', '" +
        creator +
        "', 'owner')",
      "INSERT INTO public.institutional_principal_bindings (issuer, subject, user_id) VALUES ('http://oidc-simulator:3002', 'dual-creator', '" +
        creator +
        "'), ('http://oidc-simulator:3002', 'public-unapproved', '" +
        creator +
        "')",
      approval,
    ].join("; "),
  );
  cleanup = () =>
    fixture.sql(
      [
        "DELETE FROM public.public_creator_approvals WHERE user_id = '" +
          creator +
          "'",
        "DELETE FROM public.institutional_principal_bindings WHERE user_id = '" +
          creator +
          "'",
      ].join("; "),
    );
  return { ...fixture, creator, approval };
}

async function selectPublicAccount(page: Page, account: string) {
  await page.goto("/");
  await page
    .getByRole("link", { name: "Sign in as an approved public creator" })
    .click();
  await page.getByRole("button", { name: account, exact: true }).click();
}

async function expectKind(page: Page, kind: "public" | "university") {
  const session = await page.request.get(sessionPath);
  expect(session.status()).toBe(200);
  expect(await session.json()).toMatchObject({
    kind,
    workspaces: expect.any(Array),
  });
}

test("an approved public creator publishes and reports on an ordinary survey within the approved workspace", async ({
  page,
  browser,
}) => {
  await assertPublicProvider(page);
  const {
    sql,
    workspace,
    outside,
    retentionPolicy,
    createDraft,
    publish,
    creator,
  } = approvedCreator();
  const policy = randomUUID();
  sql(
    "INSERT INTO public.university_eligibility_policies (id, workspace_id, code, version, approved_at) VALUES ('" +
      policy +
      "', '" +
      workspace +
      "', 'synthetic-public-boundary', 1, now()); " +
      "INSERT INTO public.university_eligibility_grants (policy_id, user_id, expires_at) VALUES ('" +
      policy +
      "', '" +
      creator +
      "', now() + interval '1 hour')",
  );
  const universityDraft = await createDraft();
  const universityPublication = await page.request.post(
    "/api/v1/surveys/" + universityDraft.id + "/publish",
    {
      headers: universityDraft.headers,
      data: { eligibilityMode: "university", universityPolicyId: policy },
    },
  );
  expect(universityPublication.status()).toBe(201);
  const universityLink = await universityPublication.json();
  const research = await publish();
  sql(
    "INSERT INTO public.research_consent_versions (survey_version_id, study_key, revision, notice) VALUES ('" +
      research.version +
      "', 'synthetic-consent-study', 1, 'Synthetic notice')",
  );
  const researchSurveyId = sql(
    "SELECT survey_id FROM public.survey_versions WHERE id = '" +
      research.version +
      "'",
  );

  const researchExport = await page.request.post(
    "/api/v1/surveys/" + researchSurveyId + "/exports",
    {
      headers: universityDraft.headers,
      data: { format: "jasp_csv_bundle", surveyVersionId: research.version },
    },
  );
  expect(researchExport.status()).toBe(202);
  const { id: protectedExport } = await researchExport.json();
  const protectedExportPath = "/api/v1/exports/" + protectedExport;
  await expect
    .poll(
      async () =>
        (
          await (
            await page.request.get(protectedExportPath, {
              headers: universityDraft.headers,
            })
          ).json()
        ).status,
    )
    .toBe("completed");
  expect(
    (
      await page.request.get(protectedExportPath + "/download", {
        headers: universityDraft.headers,
      })
    ).status(),
  ).toBe(200);

  await selectPublicAccount(page, "public-approved");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText("Signed in as a public creator")).toBeVisible();
  await expectKind(page, "public");
  const workspaces = await page.request.get("/api/v1/workspaces");
  expect((await workspaces.json()).map(({ id }: { id: string }) => id)).toEqual(
    [workspace],
  );
  expect(
    (await page.request.get("/api/v1/surveys?workspaceId=" + outside)).status(),
  ).toBe(403);
  await expect(
    page.getByRole("link", { name: "Survey retention" }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Development session token")).toHaveCount(0);
  expect(
    (await page.request.get("/api/v1/surveys/" + universityDraft.id)).status(),
  ).toBe(404);
  expect(
    (
      await page.request.get(
        "/api/v1/surveys/" + researchSurveyId + "/analytics",
      )
    ).status(),
  ).toBe(404);

  expect((await page.request.get(protectedExportPath)).status()).toBe(404);
  expect(
    (await page.request.get(protectedExportPath + "/download")).status(),
  ).toBe(404);
  const origin = new URL(page.url()).origin;
  const post = (path: string, data: object, requestOrigin = origin) =>
    page.request.post("/api/v1" + path, {
      headers: { Origin: requestOrigin },
      data,
    });
  expect(
    (
      await post("/surveys/" + researchSurveyId + "/exports", {
        format: "jasp_csv_bundle",
        surveyVersionId: research.version,
      })
    ).status(),
  ).toBe(404);
  expect(
    (await post("/surveys/" + universityDraft.id + "/close", {})).status(),
  ).toBe(404);
  const title = "Approved public workshop survey";
  const draftInput = {
    workspaceId: workspace,
    title,
    privacyMode: "anonymous",
    retentionPolicyId: retentionPolicy,
  };
  expect(
    (
      await post("/surveys", draftInput, "https://other.synthetic.test")
    ).status(),
  ).toBe(403);
  await page.getByLabel("Survey title").fill(title);
  await page.getByLabel("Question", { exact: true }).fill("Was this useful?");
  await page.getByLabel("Option 1", { exact: true }).fill("Useful");
  await page.getByLabel("Option 2", { exact: true }).fill("Not useful");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("status")).toHaveText("Draft saved");
  const survey = sql(
    "SELECT id FROM public.surveys WHERE workspace_id = '" +
      workspace +
      "' AND title = '" +
      title +
      "'",
  );
  expect(survey).toMatch(/^[0-9a-f-]{36}$/);

  await expect(
    page.getByRole("option", { name: "University accounts only" }),
  ).toHaveCount(0);
  await expect(
    page.getByLabel("Include synthetic research consent"),
  ).toHaveCount(0);
  const publishing = "/surveys/" + survey + "/publish";
  expect(
    (await post(publishing, { researchConsent: "synthetic" })).status(),
  ).toBe(403);
  expect(
    (
      await post(publishing, {
        eligibilityMode: "university",
        universityPolicyId: policy,
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await post(publishing, { eligibilityMode: "registry-synthetic" })
    ).status(),
  ).toBe(403);
  for (const endpoint of [
    "/admin/health",
    "/admin/integrations",
    "/admin/tools/research-consent",
    "/workspaces/" + workspace + "/university-eligibility-policies",
    "/workspaces/" + workspace + "/tools/research-consent",
  ]) {
    expect(
      (await page.request.get("/api/v1" + endpoint)).status(),
      endpoint,
    ).toBe(401);
  }
  const restricted = "/api/v1/public/s/" + universityLink.publicToken;
  expect(await (await page.request.get(restricted)).json()).toEqual({
    eligibilityRequired: true,
    eligibilityMode: "university",
  });
  expect(
    (
      await page.request.post(restricted + "/responses", {
        headers: { Origin: origin, "Idempotency-Key": randomUUID() },
        data: {
          surveyVersionId: universityLink.id,
          answers: [{ questionId: "rating", value: "useful" }],
        },
      })
    ).status(),
  ).toBe(403);

  await page.getByRole("button", { name: "Publish survey" }).click();
  const link = page.getByRole("link", { name: "Open respondent link" });
  await expect(link).toBeVisible();
  const ordinaryVersion = sql(
    "SELECT id FROM public.survey_versions WHERE survey_id = '" + survey + "'",
  );
  const live = await page.evaluate(async (quizVersionId) => {
    const result = await fetch("/api/v1/live-sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quizVersionId, mode: "live_poll" }),
    });
    return result.status;
  }, ordinaryVersion);
  expect(live).toBe(401);
  expect(
    (
      await page.request.get("/api/v1/surveys/" + survey + "/live-launch")
    ).status(),
  ).toBe(401);
  await expect(
    page.getByRole("button", { name: "Present a Live Poll" }),
  ).toHaveCount(0);
  const savedLiveRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/live-launch"))
      savedLiveRequests.push(request.url());
  });
  const surveys = page.getByRole("region", { name: "Workspace surveys" });
  await surveys.getByRole("button", { name: "Open " + title }).click();
  const details = surveys.getByRole("region", { name: "Saved survey details" });
  await expect(
    details.getByRole("button", { name: "Publish saved draft" }),
  ).toBeVisible();
  await expect(
    details.getByRole("button", { name: "Present a Live Poll" }),
  ).toHaveCount(0);
  const respondent = await browser.newContext({ baseURL: origin });
  try {
    const guest = await respondent.newPage();
    await guest.goto((await link.getAttribute("href"))!);
    await guest.getByRole("radio", { name: "Useful", exact: true }).check();
    await guest.getByRole("button", { name: "Submit response" }).click();
    await expect(guest.getByRole("status")).toHaveText("Response submitted");
  } finally {
    await respondent.close();
  }

  await details.getByRole("button", { name: "View results" }).click();
  await expect(
    page.getByRole("heading", { name: "Survey results" }),
  ).toBeVisible();
  expect(savedLiveRequests).toEqual([]);
  const downloading = page.waitForEvent("download");
  await details.getByRole("button", { name: "Export JASP CSV" }).click();
  const destination = test.info().outputPath("public-creator-jasp.zip");
  await (await downloading).saveAs(destination);
  const archive = unzipSync(await readFile(destination));
  expect(
    new TextDecoder().decode(archive["responses.csv"]).split("\r\n"),
  ).toEqual(["workshop_question", "option_1", ""]);
  expect(
    sql(
      "SELECT count(*) FROM public.export_jobs j " +
        "JOIN public.export_download_audit a ON a.export_id = j.id " +
        "WHERE j.survey_version_id = '" +
        ordinaryVersion +
        "' AND j.requested_by = '" +
        creator +
        "' AND a.requested_by = j.requested_by AND j.status = 'completed'",
    ),
  ).toBe("1");
  expect(
    sql(
      "SELECT d.eligibility_mode, v.version, count(r.id) " +
        "FROM public.survey_versions v JOIN public.distributions d ON d.survey_version_id = v.id " +
        "LEFT JOIN public.responses r ON r.survey_version_id = v.id WHERE v.survey_id = '" +
        survey +
        "' GROUP BY d.eligibility_mode, v.version",
    ),
  ).toBe("open|1|1");
});

test("signed public identities need their own approval, which revokes current browser sessions", async ({
  page,
}) => {
  await assertPublicProvider(page);
  const { sql, creator, workspace, approval, stack } = approvedCreator();
  for (const subject of [
    "public-unapproved",
    "wrong nonce",
    "wrong issuer",
    "wrong signature",
    "wrong audience",
    "expired",
  ]) {
    await selectPublicAccount(page, subject);
    await expect(page).toHaveURL(/\/auth\/public\/callback\?/);
    await expect(page.locator("body")).toContainText("UNAUTHORISED");
    expect((await page.request.get(sessionPath)).status()).toBe(401);
    expect(
      (await page.context().cookies()).some(
        ({ name }) => name === publicCookie,
      ),
    ).toBe(false);
  }
  await selectPublicAccount(page, "public-approved");
  await expectKind(page, "public");
  stack.compose("restart", "postgres");
  stack.compose("up", "-d", "--wait", "--no-recreate", "postgres");
  await expect
    .poll(
      async () =>
        (
          await page.request.get("/api/v1/health/ready").catch(() => null)
        )?.status(),
      { timeout: 15_000 },
    )
    .toBe(200);
  await page.reload();
  await expect(page.getByText("Signed in as a public creator")).toBeVisible();
  await expectKind(page, "public");
  sql(
    "UPDATE public.public_creator_approvals SET revoked_at = now(), revoked_by = '" +
      creator +
      "' WHERE issuer = '" +
      publicIssuer +
      "' AND subject = 'public-approved'",
  );
  expect((await page.request.get(sessionPath)).status()).toBe(401);
  expect(
    (
      await page.request.get("/api/v1/surveys?workspaceId=" + workspace)
    ).status(),
  ).toBe(401);
  sql(approval);
  expect((await page.request.get(sessionPath)).status()).toBe(401);
  await selectPublicAccount(page, "public-approved");
  await expectKind(page, "public");
  sql(
    "UPDATE public.workspace_memberships SET role = 'viewer' WHERE user_id = '" +
      creator +
      "' AND workspace_id = '" +
      workspace +
      "'",
  );
  expect((await page.request.get("/api/v1/workspaces")).status()).toBe(401);
  await selectPublicAccount(page, "public-approved");
  await expect(page.locator("body")).toContainText("UNAUTHORISED");
  expect((await page.request.get(sessionPath)).status()).toBe(401);
});

test("successful provider switches replace the browser identity and sign-out revokes the public proof", async ({
  page,
  browser,
}) => {
  await assertPublicProvider(page);
  const { sql, workspace, creator } = approvedCreator();
  async function selectUniversity(target = page) {
    await target.goto("/auth/university/start");
    await target
      .getByRole("button", { name: "dual-creator", exact: true })
      .click();
    await expect(target).toHaveURL(/\/$/);
  }
  const findCookie = async (name: string) =>
    (await page.context().cookies()).find((cookie) => cookie.name === name);
  const assertRevoked = (
    table: "sessions" | "public_creator_sessions",
    token: string,
  ) => {
    const hash = createHash("sha256").update(token).digest("hex");
    expect(
      sql(
        "SELECT revoked_at IS NOT NULL FROM public." +
          table +
          " WHERE token_hash = decode('" +
          hash +
          "', 'hex')",
      ),
    ).toBe("t");
  };

  await selectUniversity();
  await expectKind(page, "university");
  const firstUniversity = await findCookie(universityCookie);
  expect((await page.request.get("/api/v1/admin/integrations")).status()).toBe(
    200,
  );
  await selectPublicAccount(page, "public-unapproved");
  expect((await page.request.get("/api/v1/admin/integrations")).status()).toBe(
    200,
  );

  await selectPublicAccount(page, "public-approved");
  await expectKind(page, "public");
  expect(await findCookie(universityCookie)).toBeUndefined();
  assertRevoked("sessions", firstUniversity!.value);
  expect((await page.request.get("/api/v1/admin/integrations")).status()).toBe(
    401,
  );
  const firstPublic = await findCookie(publicCookie);
  const peer = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  try {
    await selectUniversity(await peer.newPage());
    const university = (await peer.cookies()).find(
      ({ name }) => name === universityCookie,
    )!;
    await page.context().addCookies([university]);
    expect((await page.request.get(sessionPath)).status()).toBe(401);
    expect(
      (await page.request.get("/api/v1/admin/integrations")).status(),
    ).toBe(401);
  } finally {
    await page.context().clearCookies({ name: universityCookie });
    await peer.close();
  }
  await expectKind(page, "public");
  const cloneTemplate = () =>
    page.request.post("/api/v1/templates/event-feedback/clone", {
      headers: { Origin: new URL(page.url()).origin },
      data: { workspaceId: workspace, revision: 1 },
    });
  const setTemplateMode = (mode: "all" | "university" | "approved") =>
    sql(
      "UPDATE public.creator_tool_settings SET mode = '" +
        mode +
        "' WHERE tool = 'template-copy'",
    );
  try {
    expect((await cloneTemplate()).status()).toBe(201);
    setTemplateMode("university");
    expect((await cloneTemplate()).status()).toBe(403);
    setTemplateMode("approved");
    expect((await cloneTemplate()).status()).toBe(403);
    sql(
      "INSERT INTO public.creator_tool_grants (tool, workspace_id, subject_type, subject_id) VALUES ('template-copy', '" +
        workspace +
        "', 'user', '" +
        creator +
        "')",
    );
    expect((await cloneTemplate()).status()).toBe(201);
  } finally {
    setTemplateMode("all");
  }
  expect(firstPublic).toMatchObject({
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
  });
  expect(
    (
      await page.request.get("/api/v1/me", {
        headers: { Authorization: "Bearer " + firstPublic!.value },
      })
    ).status(),
  ).toBe(401);

  await selectUniversity();
  await expectKind(page, "university");
  expect(await findCookie(publicCookie)).toBeUndefined();
  assertRevoked("public_creator_sessions", firstPublic!.value);

  await selectPublicAccount(page, "public-approved");
  const lastPublic = await findCookie(publicCookie);
  expect(lastPublic?.value).not.toBe(firstPublic?.value);
  expect(
    (
      await page.request.post("/auth/public/logout", {
        headers: { Origin: "https://other.synthetic.test" },
      })
    ).status(),
  ).toBe(403);
  await expectKind(page, "public");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(
    page.getByRole("link", { name: "Sign in as an approved public creator" }),
  ).toBeVisible();
  expect((await page.request.get(sessionPath)).status()).toBe(401);
  expect(await findCookie(publicCookie)).toBeUndefined();
  assertRevoked("public_creator_sessions", lastPublic!.value);
});

for (const [path, name] of [
  ["/admin", "operations"],
  ["/admin?view=retention", "retention"],
  ["/admin/settings", "admin settings"],
] as const) {
  test(
    "a public browser session cannot open University " + name,
    async ({ page }) => {
      await assertPublicProvider(page);
      approvedCreator();
      await selectPublicAccount(page, "public-approved");
      await expectKind(page, "public");
      await page.goto(path);
      await expect(
        page.getByRole("link", { name: "Sign in with University account" }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(
        0,
      );
      await expect(
        page.getByRole("heading", {
          name: /Service health|Recent incidents|Survey retention|Integration settings/i,
        }),
      ).toHaveCount(0);
      await expect(page.getByLabel("Tool availability")).toHaveCount(0);
      await expectKind(page, "public");
    },
  );
}
