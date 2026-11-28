import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { unzipSync } from "fflate";
import { definition, surveyFixture } from "../fixtures/survey.ts";

test("a saved Multiple Choice question shares preview, mobile collection and JASP values", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const { workspace, ownerToken, retentionPolicy, sql } = surveyFixture();
  const headers = { Authorization: "Bearer " + ownerToken };
  const title = "Synthetic campus amenities";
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
  const workspacePanel = page.getByRole("region", {
    name: "Workspace surveys",
  });
  await workspacePanel.getByRole("button", { name: "Open " + title }).click();
  const details = workspacePanel.getByRole("region", {
    name: "Saved survey details",
  });
  await details.getByRole("button", { name: "Edit saved draft" }).click();
  const questionType = details.getByLabel("Question type to add");
  await expect(
    questionType.getByRole("option", { name: "Multiple Choice" }),
  ).toHaveCount(1);
  await questionType.selectOption("multiple_choice");
  await details
    .getByRole("button", { name: "Add question", exact: true })
    .click();
  const added = details.getByRole("group", { name: "Question 2", exact: true });
  await added
    .getByLabel("Question wording")
    .fill("Which amenities did you use?");
  await added.getByLabel("Option 1 wording").fill("Wi-Fi");
  await added.getByLabel("Option 2 wording").fill("Drinking water");
  await added.getByRole("button", { name: "Add option", exact: true }).click();
  const thirdOption = added.getByLabel("Option 3 wording");
  await expect(thirdOption).toBeFocused();
  await thirdOption.fill("Power outlets");
  await added.getByRole("button", { name: "Add option", exact: true }).click();
  await added.getByRole("button", { name: "Remove option 4" }).click();
  await expect(thirdOption).toBeFocused();
  await expect(thirdOption).toHaveValue("Power outlets");
  await details.getByRole("button", { name: "Save edits" }).click();
  await expect(
    details.getByRole("button", { name: "Edit saved draft" }),
  ).toBeVisible();
  const stored = JSON.parse(
    sql(
      "SELECT draft->'pages'->0->'questions'->1 FROM public.surveys WHERE id = '" +
        id +
        "'",
    ),
  );
  expect(stored).toMatchObject({
    type: "multiple_choice",
    title: "Which amenities did you use?",
  });

  await details.getByRole("button", { name: "Preview saved draft" }).click();
  const preview = workspacePanel.getByRole("region", { name: "Draft preview" });
  await preview.getByRole("radio", { name: "Useful", exact: true }).check();
  await preview.getByRole("button", { name: "Check preview answer" }).click();
  await expect(preview.getByRole("alert")).toContainText(
    "Answer every required question",
  );
  const wifi = preview.getByRole("checkbox", { name: "Wi-Fi" });
  await wifi.focus();
  await page.keyboard.press("Space");
  await expect(wifi).toBeChecked();
  await preview.getByRole("checkbox", { name: "Drinking water" }).check();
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
  expect((await published).status()).toBe(201);
  const { id: version } = await (await published).json();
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
    await respondent
      .getByRole("radio", { name: "Useful", exact: true })
      .check();
    await respondent.getByRole("checkbox", { name: "Drinking water" }).tap();
    await respondent.getByRole("checkbox", { name: "Wi-Fi" }).tap();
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
        "SELECT answers FROM public.responses WHERE survey_version_id = '" +
          version +
          "'",
      ),
    ),
  ).toEqual([
    { questionId: "rating", value: "useful" },
    { questionId: stored.id, value: ["option_1", "option_2"] },
  ]);
  await details.getByRole("button", { name: "View results" }).click();
  await expect(details.getByText("1 response", { exact: true })).toBeVisible();
  const exporting = page.waitForEvent("download");
  await details.getByRole("button", { name: "Export JASP CSV" }).click();
  const destination = test.info().outputPath("multiple-choice.zip");
  await (await exporting).saveAs(destination);
  const zip = unzipSync(await readFile(destination));
  expect(new TextDecoder().decode(zip["responses.csv"]).split("\r\n")).toEqual([
    [
      "workshop_rating",
      ...stored.options.map(
        (option: { code: string }) => stored.code + "__" + option.code,
      ),
    ].join(","),
    "useful,1,1,0",
    "",
  ]);
});

async function openExistingChoices(page: Page, questions: object[]) {
  const { workspace, ownerToken, retentionPolicy, sql } = surveyFixture();
  const headers = { Authorization: "Bearer " + ownerToken };
  const title = "Synthetic existing options";
  const creation = await page.request.post("/api/v1/surveys", {
    headers,
    data: {
      workspaceId: workspace,
      retentionPolicyId: retentionPolicy,
      title,
      privacyMode: "anonymous",
    },
  });
  expect(creation.status()).toBe(201);
  const { id } = await creation.json();
  const save = await page.request.put("/api/v1/surveys/" + id + "/draft", {
    headers: { ...headers, "If-Match": creation.headers().etag },
    data: { schemaVersion: "1", title, pages: [{ id: "first", questions }] },
  });
  expect(save.status()).toBe(200);
  await page.goto("/");
  await page.getByLabel("Development session token").fill(ownerToken);
  await page.getByRole("button", { name: "Open workspace" }).click();
  const workspacePanel = page.getByRole("region", {
    name: "Workspace surveys",
  });
  await workspacePanel.getByRole("button", { name: "Open " + title }).click();
  const details = workspacePanel.getByRole("region", {
    name: "Saved survey details",
  });
  await details.getByRole("button", { name: "Edit saved draft" }).click();
  return {
    details,
    savedQuestions: () =>
      JSON.parse(
        sql(
          "SELECT draft->'pages'->0->'questions' FROM public.surveys WHERE id = '" +
            id +
            "'",
        ),
      ),
  };
}

test("valid hyphenated single-choice codes retain independent option wording", async ({
  page,
}) => {
  const { details, savedQuestions } = await openExistingChoices(page, [
    {
      id: "a",
      code: "first_answer",
      type: "single_choice",
      title: "First choice",
      required: true,
      options: [
        { code: "b-c", label: "Original first wording" },
        { code: "other", label: "Other" },
      ],
    },
    {
      id: "a-b",
      code: "second_answer",
      type: "single_choice",
      title: "Second choice",
      required: true,
      options: [
        { code: "c", label: "Original second wording" },
        { code: "other", label: "Other" },
      ],
    },
  ]);
  const first = details
    .getByRole("group", { name: "Question 1", exact: true })
    .getByLabel("Option 1 wording");
  const second = details
    .getByRole("group", { name: "Question 2", exact: true })
    .getByLabel("Option 1 wording");
  await first.fill("Updated first wording");
  await expect(second).toHaveValue("Original second wording");
  await details.getByRole("button", { name: "Save edits" }).click();
  await expect(
    details.getByRole("button", { name: "Edit saved draft" }),
  ).toBeVisible();
  expect(
    savedQuestions().map(
      (question: { options: { label: string }[] }) => question.options[0].label,
    ),
  ).toEqual(["Updated first wording", "Original second wording"]);
});

test("an existing Multiple Choice question can add an option with one code character available", async ({
  page,
}) => {
  const { details, savedQuestions } = await openExistingChoices(page, [
    {
      id: "long",
      code: "q".repeat(61),
      type: "multiple_choice",
      title: "One character option codes",
      required: false,
      options: [
        { code: "a", label: "First" },
        { code: "b", label: "Second" },
      ],
    },
  ]);
  await details
    .getByRole("button", { name: "Add option", exact: true })
    .click();
  const third = details.getByLabel("Option 3 wording");
  await expect(third).toBeFocused();
  await third.fill("A third option");
  await details.getByRole("button", { name: "Save edits" }).click();
  await expect(
    details.getByRole("button", { name: "Edit saved draft" }),
  ).toBeVisible();
  const options = savedQuestions()[0].options;
  expect(options).toHaveLength(3);
  expect(options.slice(0, 2).map(({ code }: { code: string }) => code)).toEqual(
    ["a", "b"],
  );
  expect(options[2]).toEqual({
    code: expect.stringMatching(/^[c-z]$/),
    label: "A third option",
  });
});
