import { readFile } from "node:fs/promises";
import { expect, test, type Request } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { definition, surveyFixture } from "../fixtures/survey.ts";

test("a creator issues an invitation and an anonymous mobile respondent completes the pinned survey", async ({
  page,
  browser,
  baseURL,
}) => {
  const { workspace, ownerToken, retentionPolicy, sql } = surveyFixture();
  const headers = { Authorization: "Bearer " + ownerToken };
  const created = await page.request.post("/api/v1/surveys", {
    headers,
    data: {
      workspaceId: workspace,
      retentionPolicyId: retentionPolicy,
      title: definition.title,
      privacyMode: "anonymous",
    },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const endpoint = "/api/v1/surveys/" + id;
  const saved = await page.request.put(endpoint + "/draft", {
    headers: { ...headers, "If-Match": created.headers().etag },
    data: definition,
  });
  expect(saved.status()).toBe(200);

  await page.goto("/");
  await page.getByLabel("Development session token").fill(ownerToken);
  await page.getByRole("button", { name: "Open workspace" }).click();
  const surveys = page.getByRole("region", { name: "Workspace surveys" });
  await surveys
    .getByRole("button", { name: "Open " + definition.title })
    .click();
  const details = surveys.getByRole("region", { name: "Saved survey details" });
  await details.getByRole("button", { name: "Publish saved draft" }).click();
  const audience = details.getByRole("combobox", {
    name: "Audience",
    exact: true,
  });
  await expect(
    audience.getByRole("option", { name: "Invitation link only", exact: true }),
  ).toHaveCount(1);
  await audience.selectOption("invitation");
  const pendingPublication = page.waitForResponse((response) =>
    response.url().endsWith(endpoint + "/publish"),
  );
  await details.getByRole("button", { name: "Publish version" }).click();
  const published = await pendingPublication;
  expect(published.status()).toBe(201);
  const version = await published.json();
  expect(version.publicToken).toBeUndefined();
  await expect(
    details.getByRole("button", { name: "Show survey QR code" }),
  ).toHaveCount(0);
  await expect(
    details.getByRole("link", { name: "Open new respondent link" }),
  ).toHaveCount(0);
  const pendingInvitation = page.waitForResponse((response) =>
    response.url().endsWith(endpoint + "/invitations"),
  );
  await details.getByRole("button", { name: "Create invitation link" }).click();
  const invitation = await pendingInvitation;
  expect(invitation.status()).toBe(201);
  const { path } = await invitation.json();
  expect(path).toMatch(/^\/invite#[A-Za-z0-9_-]{43}$/);
  await expect(
    details.getByRole("link", { name: "Open invitation link" }),
  ).toHaveAttribute("href", path);

  const mobile = await browser.newContext({
    baseURL,
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  try {
    await mobile.addCookies([
      {
        name: "synthetic_session_probe",
        value: "must-not-send",
        url: baseURL!,
      },
    ]);
    const respondent = await mobile.newPage();
    const requests: Request[] = [];
    respondent.on("request", (request) => requests.push(request));
    await respondent.goto(path);
    await expect(respondent).toHaveURL(/\/invite$/);
    await respondent
      .getByRole("radio", { name: "Useful", exact: true })
      .check();
    await respondent.getByRole("button", { name: "Submit response" }).tap();
    await expect(respondent.getByRole("status")).toHaveText(
      "Response submitted",
    );

    const token = path.slice("/invite#".length);
    for (const request of requests) expect(request.url()).not.toContain(token);
    const invitationRequests = requests.filter((request) =>
      request.url().includes("/api/v1/public/invitation"),
    );
    expect(invitationRequests.map((request) => request.method())).toEqual([
      "GET",
      "POST",
    ]);
    for (const request of invitationRequests) {
      const sent = await request.allHeaders();
      expect(sent["x-survey-invitation"]).toBe(token);
      expect(sent.cookie).toBeUndefined();
      expect(sent.authorization).toBeUndefined();
      if (request.method() === "POST") {
        expect(sent["idempotency-key"]).toBeTruthy();
        expect(sent["idempotency-key"]).not.toBe(token);
      }
    }
    const revisit = await mobile.newPage();
    await revisit.goto(path);
    await expect(
      revisit.getByText("Survey not found", { exact: true }),
    ).toBeVisible();
  } finally {
    await mobile.close();
  }

  const answers = [{ questionId: "rating", value: "useful" }];
  expect(
    JSON.parse(
      sql(
        `SELECT jsonb_agg(answers) FROM public.responses WHERE survey_version_id = '${version.id}'`,
      ),
    ),
  ).toEqual([answers]);
  await details.getByRole("button", { name: "View results" }).click();
  await expect(details.getByText("1 response", { exact: true })).toBeVisible();
  const exporting = page.waitForEvent("download");
  await details.getByRole("button", { name: "Export JASP CSV" }).click();
  const destination = test.info().outputPath("invitation.zip");
  await (await exporting).saveAs(destination);
  const archive = unzipSync(await readFile(destination));
  expect(strFromU8(archive["responses.csv"])).toBe(
    "workshop_rating\r\nuseful\r\n",
  );
  expect(JSON.parse(strFromU8(archive["manifest.json"]))).toMatchObject({
    surveyVersionId: version.id,
    responseCount: 1,
  });
  for (const entry of Object.values(archive))
    expect(strFromU8(entry)).not.toContain(path.slice("/invite#".length));
});
