import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { unzipSync } from "fflate";
import { definition, surveyFixture } from "../fixtures/survey.ts";

test("a saved Long text question supports keyboard preview, mobile response and JASP export", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const { workspace, ownerToken, retentionPolicy, sql } = surveyFixture();
  const headers = { Authorization: "Bearer " + ownerToken };
  const title = "Synthetic campus workshop feedback";
  const created = await page.request.post("/api/v1/surveys", {
    headers,
    data: {
      workspaceId: workspace,
      retentionPolicyId: retentionPolicy,
      title,
      privacyMode: "anonymous",
    },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const endpoint = "/api/v1/surveys/" + id;
  const saved = await page.request.put(endpoint + "/draft", {
    headers: { ...headers, "If-Match": created.headers().etag },
    data: { ...definition, title },
  });
  expect(saved.status()).toBe(200);
  await page.goto("/");
  await page.getByLabel("Development session token").fill(ownerToken);
  await page.getByRole("button", { name: "Open workspace" }).click();
  const workspaceSurveys = page.getByRole("region", {
    name: "Workspace surveys",
  });
  await workspaceSurveys.getByRole("button", { name: "Open " + title }).click();
  const details = workspaceSurveys.getByRole("region", {
    name: "Saved survey details",
  });
  await details.getByRole("button", { name: "Edit saved draft" }).click();
  const types = details.getByLabel("Question type to add");
  await expect(
    types.getByRole("option", { name: "Long text", exact: true }),
  ).toHaveCount(1);
  await types.selectOption("long_text");
  await details
    .getByRole("button", { name: "Add question", exact: true })
    .press("Enter");
  const question = "Describe your experience";
  const added = details.getByRole("group", { name: "Question 2", exact: true });
  await added.getByLabel("Question wording").fill(question);
  await details.getByRole("button", { name: "Save edits" }).click();
  await expect(
    details.getByRole("button", { name: "Edit saved draft" }),
  ).toBeVisible();
  const stored = JSON.parse(
    sql(
      `SELECT draft->'pages'->0->'questions'->1 FROM public.surveys WHERE id = '${id}'`,
    ),
  );
  expect(stored.type).toBe("long_text");

  await details.getByRole("button", { name: "Preview saved draft" }).click();
  const preview = workspaceSurveys.getByRole("region", {
    name: "Draft preview",
  });
  const field = preview.getByRole("textbox", { name: question });
  await expect(field).toHaveAttribute("maxlength", "5000");
  expect(await field.evaluate((element) => element.tagName)).toBe("TEXTAREA");
  await preview.getByRole("radio", { name: "Useful", exact: true }).check();
  await field.focus();
  await page.keyboard.insertText("Preview first line");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("Preview second line");
  await expect(field).toHaveValue("Preview first line\nPreview second line");
  await preview.getByRole("button", { name: "Check preview answer" }).click();
  await expect(preview.getByRole("status")).toHaveText(
    "Preview answer checked",
  );
  await preview.getByRole("button", { name: "Close preview" }).click();

  await details.getByRole("button", { name: "Publish saved draft" }).click();
  await details
    .getByRole("combobox", { name: "Audience", exact: true })
    .selectOption("open");
  const publishing = page.waitForResponse((response) =>
    response.url().endsWith(endpoint + "/publish"),
  );
  await details.getByRole("button", { name: "Publish version" }).click();
  const published = await publishing;
  expect(published.status()).toBe(201);
  const { id: version } = await published.json();
  const link = details.getByRole("link", { name: "Open new respondent link" });
  await expect(link).toBeVisible();
  const mobile = await browser.newContext({
    baseURL,
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  const value =
    "First line of synthetic feedback.\n" +
    "More details. ".repeat(40).trimEnd();
  try {
    const respondent = await mobile.newPage();
    await respondent.goto((await link.getAttribute("href"))!);
    await respondent
      .getByRole("radio", { name: "Useful", exact: true })
      .check();
    await respondent.getByRole("textbox", { name: question }).fill(value);
    await respondent.getByRole("button", { name: "Submit response" }).click();
    await expect(respondent.getByRole("status")).toHaveText(
      "Response submitted",
    );
  } finally {
    await mobile.close();
  }
  expect(
    JSON.parse(
      sql(
        `SELECT answers FROM public.responses WHERE survey_version_id = '${version}'`,
      ),
    ),
  ).toEqual([
    { questionId: "rating", value: "useful" },
    { questionId: stored.id, value },
  ]);
  await details.getByRole("button", { name: "View results" }).click();
  await expect(details.getByText("1 response", { exact: true })).toBeVisible();
  const download = page.waitForEvent("download");
  await details.getByRole("button", { name: "Export JASP CSV" }).click();
  const destination = test.info().outputPath("long-text-jasp.zip");
  await (await download).saveAs(destination);
  const zip = unzipSync(await readFile(destination));
  expect(new TextDecoder().decode(zip["responses.csv"])).toBe(
    "workshop_rating," + stored.code + '\r\nuseful,"' + value + '"\r\n',
  );
});
