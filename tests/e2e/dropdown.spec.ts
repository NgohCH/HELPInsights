import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { surveyFixture } from "../fixtures/survey.ts";

type SavedDropdown = {
  id: string;
  code: string;
  options: Array<{ code: string; label: string }>;
};

test("a saved Dropdown is a labelled native select in preview and mobile responses", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const { workspace, ownerToken, retentionPolicy, sql } = surveyFixture();
  const headers = { Authorization: "Bearer " + ownerToken };
  const title = "Synthetic facility preference";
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
  const seededDraft = await page.request.put(endpoint + "/draft", {
    headers: { ...headers, "If-Match": created.headers().etag },
    data: {
      schemaVersion: "1",
      title,
      pages: [{ id: "first", questions: [] }],
    },
  });
  expect(seededDraft.status()).toBe(200);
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
    type.getByRole("option", { name: "Dropdown", exact: true }),
  ).toHaveCount(1);
  await type.selectOption("dropdown");
  await details
    .getByRole("button", { name: "Add question", exact: true })
    .click();
  const question = details.getByRole("group", {
    name: "Question 1",
    exact: true,
  });
  await question.getByLabel("Question wording").fill("Preferred facility");
  await question.getByLabel("Option 1 wording").fill("Gym");
  await question.getByLabel("Option 2 wording").fill("Library");
  await question
    .getByRole("button", { name: "Add option", exact: true })
    .click();
  const third = question.getByLabel("Option 3 wording");
  await expect(third).toBeFocused();
  await third.fill("Café");
  await save.click();
  await expect(edit).toBeVisible();

  const readDraft = (): SavedDropdown =>
    JSON.parse(
      sql(
        `SELECT draft->'pages'->0->'questions'->0 FROM public.surveys WHERE id = '${surveyId}'`,
      ),
    );
  const before = readDraft();
  await edit.click();
  await question.getByLabel("Option 2 wording").fill("Quiet library");
  await save.click();
  await expect(edit).toBeVisible();
  const saved = readDraft();
  expect(saved.id).toBe(before.id);
  expect(saved.code).toBe(before.code);
  expect(saved.options.map(({ code }) => code)).toEqual(
    before.options.map(({ code }) => code),
  );
  expect(saved.options.map(({ label }) => label)).toEqual([
    "Gym",
    "Quiet library",
    "Café",
  ]);

  await details.getByRole("button", { name: "Preview saved draft" }).click();
  const preview = surveys.getByRole("region", { name: "Draft preview" });
  const choice = preview.getByRole("combobox", {
    name: "Preferred facility",
    exact: true,
  });
  expect(
    await choice.evaluate(
      (input) => input instanceof HTMLSelectElement && !input.multiple,
    ),
  ).toBe(true);
  await expect(choice).toHaveValue("");
  await expect(choice.locator("option").first()).toHaveAttribute("value", "");
  await expect(choice.locator("option").first()).not.toHaveText("");
  expect(
    await choice.evaluate(
      (input: HTMLSelectElement) => input.validity.valueMissing,
    ),
  ).toBe(true);
  await choice.focus();
  await page.keyboard.press("End");
  await expect(choice).toHaveValue(saved.options[2].code);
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
    viewport: { width: 390, height: 844 },
  });
  try {
    const respondent = await mobile.newPage();
    await respondent.goto((await link.getAttribute("href"))!);
    const field = respondent.getByRole("combobox", {
      name: "Preferred facility",
      exact: true,
    });
    expect(
      await field.evaluate(
        (input) => input instanceof HTMLSelectElement && !input.multiple,
      ),
    ).toBe(true);
    await expect(field).toHaveValue("");
    await field.selectOption({ label: "Quiet library" });
    await expect(field).toHaveValue(saved.options[1].code);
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
  ).toEqual([{ questionId: saved.id, value: saved.options[1].code }]);

  await details.getByRole("button", { name: "View results" }).click();
  await expect(details.getByText("1 response", { exact: true })).toBeVisible();
  const exporting = page.waitForEvent("download");
  await details.getByRole("button", { name: "Export JASP CSV" }).click();
  const destination = test.info().outputPath("dropdown.zip");
  await (await exporting).saveAs(destination);
  const zip = unzipSync(await readFile(destination));
  expect(strFromU8(zip["responses.csv"])).toBe(
    `${saved.code}\r\n${saved.options[1].code}\r\n`,
  );
  expect(strFromU8(zip["codebook.csv"])).toContain(
    `${saved.code},${saved.id},Preferred facility,nominal,${saved.options[1].code},Quiet library,blank,${version}`,
  );
});
