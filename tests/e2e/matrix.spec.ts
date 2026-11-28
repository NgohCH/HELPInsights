import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { definition, surveyFixture } from "../fixtures/survey.ts";

type SavedMatrix = {
  id: string;
  code: string;
  type: string;
  rows: { code: string; label: string }[];
  options: { code: string; label: string }[];
};

test("saved Matrix supports independent keyboard and mobile rows and exports older labels", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const { workspace, ownerToken, retentionPolicy, sql } = surveyFixture();
  const headers = { Authorization: "Bearer " + ownerToken };
  const title = "Synthetic room and support ratings";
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
  const { id: surveyId } = await created.json();
  const endpoint = "/api/v1/surveys/" + surveyId;
  const seeded = await page.request.put(endpoint + "/draft", {
    headers: { ...headers, "If-Match": created.headers().etag },
    data: {
      schemaVersion: "1",
      title,
      pages: [{ id: "first", questions: [] }],
    },
  });
  expect(seeded.status()).toBe(200);
  await page.goto("/");
  await page.getByLabel("Development session token").fill(ownerToken);
  await page.getByRole("button", { name: "Open workspace" }).click();

  const surveys = page.getByRole("region", { name: "Workspace surveys" });
  await surveys.getByRole("button", { name: "Open " + title }).click();
  const details = surveys.getByRole("region", { name: "Saved survey details" });
  const edit = details.getByRole("button", { name: "Edit saved draft" });
  const save = details.getByRole("button", { name: "Save edits" });
  await edit.click();
  const type = details.getByLabel("Question type to add");
  await expect(
    type.getByRole("option", { name: "Matrix", exact: true }),
  ).toHaveCount(1);
  await type.selectOption("matrix");
  await details
    .getByRole("button", { name: "Add question", exact: true })
    .click();
  const editor = details.getByRole("group", {
    name: "Question 1",
    exact: true,
  });
  await editor.getByLabel("Question wording").fill("Rate the facilities");
  await editor.getByLabel("Row 1 wording").fill("Workshop room");
  await editor.getByLabel("Row 2 wording").fill("Help desk");
  await editor.getByLabel("Option 1 wording").fill("Good");
  await editor.getByLabel("Option 2 wording").fill("Fair");
  await editor.getByRole("button", { name: "Add row", exact: true }).click();
  await expect(editor.getByLabel("Row 3 wording")).toBeFocused();
  await editor.getByLabel("Row 3 wording").fill("Campus map");
  await save.click();
  await expect(edit).toBeVisible();
  const readDraft = (): SavedMatrix =>
    JSON.parse(
      sql(
        `SELECT draft->'pages'->0->'questions'->0 FROM public.surveys WHERE id = '${surveyId}'`,
      ),
    );
  const saved = readDraft();
  expect(saved.type).toBe("matrix");
  expect(saved.rows.map(({ label }) => label)).toEqual([
    "Workshop room",
    "Help desk",
    "Campus map",
  ]);
  expect(saved.options.map(({ label }) => label)).toEqual(["Good", "Fair"]);

  await details.getByRole("button", { name: "Preview saved draft" }).click();
  const preview = surveys.getByRole("region", { name: "Draft preview" });
  const firstRow = preview.getByRole("group", {
    name: "Workshop room",
    exact: true,
  });
  const good = firstRow.getByRole("radio", { name: "Good", exact: true });
  const fair = firstRow.getByRole("radio", { name: "Fair", exact: true });
  await expect(firstRow.getByRole("radio")).toHaveCount(2);
  await good.focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowRight");
  await expect(fair).toBeChecked();
  for (const name of ["Help desk", "Campus map"]) {
    const group = preview.getByRole("group", { name, exact: true });
    for (const option of ["Good", "Fair"])
      await expect(
        group.getByRole("radio", { name: option, exact: true }),
      ).not.toBeChecked();
    await group.getByRole("radio", { name: "Good", exact: true }).check();
  }
  await expect(fair).toBeChecked();
  await preview.getByRole("button", { name: "Check preview answer" }).click();
  await expect(preview.getByRole("status")).toHaveText(
    "Preview answer checked",
  );
  await preview.getByRole("button", { name: "Close preview" }).click();

  async function publish() {
    await details.getByRole("button", { name: "Publish saved draft" }).click();
    await details
      .getByRole("combobox", { name: "Audience", exact: true })
      .selectOption("open");
    const publication = page.waitForResponse((response) =>
      response.url().endsWith(endpoint + "/publish"),
    );
    await details.getByRole("button", { name: "Publish version" }).click();
    const response = await publication;
    expect(response.status()).toBe(201);
    return (await response.json()).id as string;
  }
  const original = await publish();
  const link = details.getByRole("link", { name: "Open new respondent link" });
  await expect(link).toBeVisible();
  const mobile = await browser.newContext({
    baseURL,
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  const selection = [saved.options[1], saved.options[0], saved.options[1]];
  try {
    const respondent = await mobile.newPage();
    await respondent.goto((await link.getAttribute("href"))!);
    for (const [index, row] of saved.rows.entries()) {
      await respondent
        .getByRole("group", { name: row.label, exact: true })
        .getByRole("radio", { name: selection[index].label, exact: true })
        .tap();
    }
    await respondent.getByRole("button", { name: "Submit response" }).tap();
    await expect(respondent.getByRole("status")).toHaveText(
      "Response submitted",
    );
  } finally {
    await mobile.close();
  }
  expect(
    JSON.parse(
      sql(
        `SELECT answers FROM public.responses WHERE survey_version_id = '${original}'`,
      ),
    ),
  ).toEqual([
    {
      questionId: saved.id,
      value: Object.fromEntries(
        saved.rows.map(({ code }, index) => [code, selection[index].code]),
      ),
    },
  ]);

  await edit.click();
  await editor.getByLabel("Row 2 wording").fill("Welcome desk");
  await editor.getByLabel("Option 1 wording").fill("Excellent");
  await save.click();
  await expect(edit).toBeVisible();
  const changed = readDraft();
  expect(changed.id).toBe(saved.id);
  expect(changed.rows.map(({ code }) => code)).toEqual(
    saved.rows.map(({ code }) => code),
  );
  expect(changed.options.map(({ code }) => code)).toEqual(
    saved.options.map(({ code }) => code),
  );
  expect(changed.rows[1].label).toBe("Welcome desk");
  expect(changed.options[0].label).toBe("Excellent");
  const newer = await publish();
  expect(newer).not.toBe(original);

  await details
    .getByRole("combobox", { name: "Reporting publication" })
    .selectOption(original);
  await details.getByRole("button", { name: "View results" }).click();
  await expect(details.getByText("1 response", { exact: true })).toBeVisible();
  const downloading = page.waitForEvent("download");
  await details.getByRole("button", { name: "Export JASP CSV" }).click();
  const destination = test.info().outputPath("matrix.zip");
  await (await downloading).saveAs(destination);
  const archive = unzipSync(await readFile(destination));
  const columns = saved.rows.map(({ code }) => saved.code + "__" + code);
  expect(strFromU8(archive["responses.csv"])).toBe(
    columns.join(",") +
      "\r\n" +
      selection.map(({ code }) => code).join(",") +
      "\r\n",
  );
  expect(JSON.parse(strFromU8(archive["manifest.json"]))).toMatchObject({
    surveyVersionId: original,
    columns,
  });
  const book = strFromU8(archive["codebook.csv"]);
  expect(book).toContain(
    `${columns[1]},${saved.id},Rate the facilities — Help desk,nominal,${saved.options[0].code},Good,blank,${original}`,
  );
  expect(book).not.toContain("Welcome desk");
  expect(book).not.toContain("Excellent");
});

test("mobile respondents can clear an optional Matrix without clearing another answer", async ({
  page,
  browser,
  baseURL,
}) => {
  const { workspace, ownerToken, retentionPolicy, sql } = surveyFixture();
  const headers = { Authorization: "Bearer " + ownerToken };
  const title = "Synthetic optional Matrix clearing";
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
  const survey = "/api/v1/surveys/" + id;
  const [firstPage] = definition.pages;
  const saved = await page.request.put(survey + "/draft", {
    headers: { ...headers, "If-Match": created.headers().etag },
    data: {
      ...definition,
      title,
      pages: [
        {
          ...firstPage,
          questions: [
            ...firstPage.questions,
            {
              id: "access_matrix",
              code: "access_matrix",
              type: "matrix",
              title: "Rate facility access",
              required: false,
              rows: [
                { code: "entrance", label: "Entrance" },
                { code: "room", label: "Workshop room" },
              ],
              options: [
                { code: "good", label: "Good" },
                { code: "fair", label: "Fair" },
              ],
            },
          ],
        },
      ],
    },
  });
  expect(saved.status()).toBe(200);
  const published = await page.request.post(survey + "/publish", {
    headers,
    data: { eligibilityMode: "open" },
  });
  expect(published.status()).toBe(201);
  const { id: versionId, publicToken } = await published.json();

  const mobile = await browser.newContext({
    baseURL,
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  try {
    const respondent = await mobile.newPage();
    await respondent.goto("/respond/" + publicToken);
    const otherAnswer = respondent.getByRole("radio", {
      name: "Useful",
      exact: true,
    });
    await otherAnswer.tap();
    await expect(otherAnswer).toBeChecked();
    const matrix = respondent.getByRole("group", {
      name: "Rate facility access",
      exact: true,
    });
    const accidental = matrix
      .getByRole("group", { name: "Entrance", exact: true })
      .getByRole("radio", { name: "Good", exact: true });
    await accidental.tap();
    await expect(accidental).toBeChecked();
    const clear = matrix.getByRole("button", {
      name: "Clear Matrix answers",
      exact: true,
    });
    await expect(clear).toBeVisible();
    expect(await clear.evaluate((button) => button.tabIndex)).toBe(0);
    await clear.focus();
    await expect(clear).toBeFocused();
    await respondent.keyboard.press("Enter");
    const matrixAnswers = matrix.getByRole("radio");
    await expect(matrixAnswers).toHaveCount(4);
    for (const radio of await matrixAnswers.all())
      await expect(radio).not.toBeChecked();
    await expect(otherAnswer).toBeChecked();
    await respondent.getByRole("button", { name: "Submit response" }).tap();
    await expect(respondent.getByRole("status")).toHaveText(
      "Response submitted",
    );
  } finally {
    await mobile.close();
  }

  expect(
    JSON.parse(
      sql(
        `SELECT answers FROM public.responses WHERE survey_version_id = '${versionId}'`,
      ),
    ),
  ).toEqual([{ questionId: "rating", value: "useful" }]);
});
