import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { surveyFixture } from "../fixtures/survey.ts";

test("a saved Date uses a labelled native input in preview and mobile collection across time zones", async ({
  page,
  browser,
  baseURL,
}) => {
  const { workspace, ownerToken, retentionPolicy, sql } = surveyFixture();
  const headers = { Authorization: "Bearer " + ownerToken };
  const title = "Synthetic visit date";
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
    data: {
      schemaVersion: "1",
      title,
      pages: [{ id: "first", questions: [] }],
    },
  });
  expect(saved.status()).toBe(200);
  await page.goto("/");
  await page.getByLabel("Development session token").fill(ownerToken);
  await page.getByRole("button", { name: "Open workspace" }).click();
  const surveys = page.getByRole("region", { name: "Workspace surveys" });
  await surveys.getByRole("button", { name: "Open " + title }).click();
  const details = surveys.getByRole("region", { name: "Saved survey details" });
  await details.getByRole("button", { name: "Edit saved draft" }).click();
  const type = details.getByLabel("Question type to add");
  await expect(
    type.getByRole("option", { name: "Date", exact: true }),
  ).toHaveCount(1);
  await type.selectOption("date");
  await details
    .getByRole("button", { name: "Add question", exact: true })
    .click();
  const question = details.getByRole("group", {
    name: "Question 1",
    exact: true,
  });
  await question.getByLabel("Question wording").fill("Visit date");
  await details.getByRole("button", { name: "Save edits" }).click();
  await expect(
    details.getByRole("button", { name: "Edit saved draft" }),
  ).toBeVisible();
  const stored = JSON.parse(
    sql(
      `SELECT draft->'pages'->0->'questions'->0 FROM public.surveys WHERE id = '${id}'`,
    ),
  );
  expect(stored).toMatchObject({ type: "date", title: "Visit date" });

  await details.getByRole("button", { name: "Preview saved draft" }).click();
  const preview = surveys.getByRole("region", { name: "Draft preview" });

  const date = preview.getByLabel("Visit date", { exact: true });
  await expect(date).toHaveAttribute("type", "date");
  await expect(date).toHaveAttribute("min", "0001-01-01");
  await expect(date).toHaveAttribute("max", "9999-12-31");
  await date.focus();
  await expect(date).toBeFocused();
  await date.fill("2000-02-29");
  await preview.getByRole("button", { name: "Check preview answer" }).click();
  await expect(preview.getByRole("status")).toHaveText(
    "Preview answer checked",
  );
  await preview.getByRole("button", { name: "Close preview" }).click();

  await details.getByRole("button", { name: "Publish saved draft" }).click();
  await details
    .getByRole("combobox", { name: "Audience", exact: true })
    .selectOption("open");
  const published = page.waitForResponse((response) =>
    response.url().endsWith(endpoint + "/publish"),
  );
  await details.getByRole("button", { name: "Publish version" }).click();
  const publication = await published;
  expect(publication.status()).toBe(201);
  const { id: version } = await publication.json();
  const link = details.getByRole("link", { name: "Open new respondent link" });
  await expect(link).toBeVisible();
  const mobile = await browser.newContext({
    baseURL,
    isMobile: true,
    hasTouch: true,
    locale: "en-NZ",
    timezoneId: "Pacific/Kiritimati",
    viewport: { width: 390, height: 844 },
  });
  try {
    const respondent = await mobile.newPage();
    await respondent.goto((await link.getAttribute("href"))!);
    const field = respondent.getByLabel("Visit date", { exact: true });
    await expect(field).toHaveAttribute("type", "date");
    expect(
      await field.evaluate(
        (input: HTMLInputElement) => input.validity.valueMissing,
      ),
    ).toBe(true);
    await field.fill("2024-02-29");
    await expect(field).toHaveValue("2024-02-29");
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
  ).toEqual([{ questionId: stored.id, value: "2024-02-29" }]);

  await details.getByRole("button", { name: "View results" }).click();
  await expect(details.getByText("1 response", { exact: true })).toBeVisible();
  const exporting = page.waitForEvent("download");
  await details.getByRole("button", { name: "Export JASP CSV" }).click();
  const destination = test.info().outputPath("date.zip");
  await (await exporting).saveAs(destination);
  const zip = unzipSync(await readFile(destination));
  expect(strFromU8(zip["responses.csv"])).toBe(
    `${stored.code}\r\n2024-02-29\r\n`,
  );
  expect(strFromU8(zip["codebook.csv"])).toContain(
    `${stored.code},${stored.id},Visit date,text,,,blank,${version}`,
  );
});
