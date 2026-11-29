import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { definition, surveyFixture } from "../fixtures/survey.ts";

const message = "This survey has reached its response limit";
const mobile = {
  isMobile: true,
  hasTouch: true,
  viewport: { width: 390, height: 844 },
};
test.use(mobile);

test("a saved public response limit preserves the original mobile receipt and version export", async ({
  page,
  browser,
  baseURL,
}) => {
  const { workspace, retentionPolicy, ownerToken, sql } = surveyFixture();
  const headers = { Authorization: "Bearer " + ownerToken };
  const seed = await page.request.post("/api/v1/surveys", {
    headers,
    data: {
      workspaceId: workspace,
      retentionPolicyId: retentionPolicy,
      title: definition.title,
      privacyMode: "anonymous",
    },
  });
  expect(seed.status()).toBe(201);
  const { id } = await seed.json();
  const endpoint = "/api/v1/surveys/" + id;
  const draft = await page.request.put(endpoint + "/draft", {
    headers: { ...headers, "If-Match": seed.headers().etag },
    data: definition,
  });
  expect(draft.status()).toBe(200);

  await page.goto("/");
  await page.getByLabel("Development session token").fill(ownerToken);
  await page.getByRole("button", { name: "Open workspace" }).tap();
  await page.getByRole("button", { name: "Open " + definition.title }).tap();
  const details = page.getByRole("region", { name: "Saved survey details" });
  async function publish(limit?: number) {
    await details.getByRole("button", { name: "Publish saved draft" }).tap();
    await details
      .getByRole("combobox", { name: "Audience" })
      .selectOption("open");
    const responseLimit = details.getByLabel("Response limit", { exact: true });
    await expect(responseLimit).toBeVisible();
    await expect(responseLimit).toHaveValue("");
    if (limit !== undefined) {
      await responseLimit.pressSequentially("1e");
      await expect(responseLimit).toHaveAttribute("aria-invalid", "true");
      await expect(
        details.getByRole("button", { name: "Publish version" }),
      ).toBeDisabled();
      await responseLimit.fill(String(limit));
    }
    const publishing = page.waitForResponse(
      (response) =>
        response.url().endsWith(endpoint + "/publish") &&
        response.request().method() === "POST",
    );
    await details.getByRole("button", { name: "Publish version" }).tap();
    const result = await publishing;
    expect(result.status()).toBe(201);
    const sent = result.request().postDataJSON();
    if (limit === undefined) expect(sent).not.toHaveProperty("responseLimit");
    else expect(sent.responseLimit).toBe(limit);
    const version: { id: string; publicToken: string } = await result.json();
    expect(version.id).toMatch(/^[a-f0-9-]{36}$/);
    await expect(
      details.getByRole("link", { name: "Open new respondent link" }),
    ).toHaveAttribute("href", "/respond/" + version.publicToken);
    return version;
  }
  const original = await publish(1);

  const firstContext = await browser.newContext({ ...mobile, baseURL });
  const nextContext = await browser.newContext({ ...mobile, baseURL });
  async function respond(guest: Page, token: string, label: string) {
    await guest.goto("/respond/" + token);
    await guest.getByRole("radio", { name: label, exact: true }).check();
    const submitting = guest.waitForResponse(
      (response) =>
        response.url().endsWith("/public/s/" + token + "/responses") &&
        response.request().method() === "POST",
    );
    await guest.getByRole("button", { name: "Submit response" }).tap();
    return submitting;
  }
  try {
    const first = await firstContext.newPage();
    const next = await nextContext.newPage();
    const accepted = await respond(first, original.publicToken, "Useful");
    expect(accepted.status()).toBe(201);
    await expect(first.getByRole("status")).toHaveText("Response submitted");
    const denied = await respond(next, original.publicToken, "Not useful");
    expect(denied.status()).toBe(409);
    expect(denied.request().headers()["idempotency-key"]).not.toBe(
      accepted.request().headers()["idempotency-key"],
    );
    await expect(next.getByRole("alert")).toHaveText(message);
    await expect(
      next.getByText("Response submitted", { exact: true }),
    ).toHaveCount(0);

    const later = await publish();
    expect(later.id).not.toBe(original.id);
    expect(
      (await respond(first, later.publicToken, "Not useful")).status(),
    ).toBe(201);
    expect(
      (await respond(next, later.publicToken, "Not useful")).status(),
    ).toBe(201);
    expect(
      sql(`SELECT survey_version_id, count(*) FROM public.responses
      WHERE survey_version_id IN ('${original.id}', '${later.id}')
      GROUP BY survey_version_id ORDER BY count(*)`),
    ).toBe(original.id + "|1\n" + later.id + "|2");

    await details
      .getByRole("combobox", { name: "Reporting publication" })
      .selectOption(original.id);
    await details.getByRole("button", { name: "View results" }).tap();
    await expect(
      details.getByText("1 response", { exact: true }),
    ).toBeVisible();
    const downloading = page.waitForEvent("download");
    await details.getByRole("button", { name: "Export JASP CSV" }).tap();
    const archive = unzipSync(
      await readFile((await (await downloading).path())!),
    );
    expect(strFromU8(archive["responses.csv"])).toBe(
      "workshop_rating\r\nuseful\r\n",
    );
  } finally {
    await Promise.all([firstContext.close(), nextContext.close()]);
  }
});
