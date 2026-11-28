import { readFile } from "node:fs/promises";
import { expect, test, type Locator } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { randomizationDraft as draft } from "../fixtures/question-randomization.ts";
import { surveyFixture } from "../fixtures/survey.ts";

const collectionPage = "Workshop feedback page";
const authored = ["sentence", "rating", "details", "suggestion"];
const shuffled = ["suggestion", "rating", "details", "sentence"];

async function fieldOrder(region: Locator) {
  return region
    .locator("input[name]")
    .evaluateAll((inputs) => [
      ...new Set(inputs.map((input) => input.getAttribute("name"))),
    ]);
}

test("saved page randomization preserves same-page logic, stable answers and authored export", async ({
  page,
  browser,
  baseURL,
}) => {
  const { workspace, ownerToken, retentionPolicy, sql } = surveyFixture();
  const headers = { Authorization: "Bearer " + ownerToken };
  const staged = await page.request.post("/api/v1/surveys", {
    headers,
    data: {
      workspaceId: workspace,
      retentionPolicyId: retentionPolicy,
      title: draft.title,
      privacyMode: "anonymous",
    },
  });
  expect(staged.status()).toBe(201);
  const { id } = await staged.json();
  const endpoint = "/api/v1/surveys/" + id;
  const seeded = await page.request.put(endpoint + "/draft", {
    headers: { ...headers, "If-Match": staged.headers().etag },
    data: draft,
  });
  expect(seeded.status()).toBe(200);

  await page.addInitScript(() => {
    Math.random = () => 0;
  });
  await page.goto("/");
  await page.getByLabel("Development session token").fill(ownerToken);
  await page.getByRole("button", { name: "Open workspace" }).click();
  await page.getByRole("button", { name: "Open " + draft.title }).click();
  const details = page.getByRole("region", { name: "Saved survey details" });
  const edit = details.getByRole("button", { name: "Edit saved draft" });
  await edit.click();
  const randomize = details
    .getByRole("group", { name: collectionPage, exact: true })
    .getByRole("checkbox", { name: "Randomize independent questions" });
  await expect(randomize).toBeVisible();
  await expect(randomize).not.toBeChecked();
  await randomize.focus();
  await randomize.press("Space");
  await details.getByRole("button", { name: "Save edits" }).click();
  await expect(edit).toBeVisible();

  await details.getByRole("button", { name: "Preview saved draft" }).click();
  const preview = page.getByRole("region", { name: "Draft preview" });
  await expect(preview.getByRole("heading", { level: 3 })).toHaveText([
    collectionPage,
    "About the workshop",
  ]);
  const previewPage = preview.getByRole("region", {
    name: collectionPage,
    exact: true,
  });
  await expect
    .poll(() => fieldOrder(previewPage))
    .toEqual(["suggestion", "rating", "sentence"]);
  await page.evaluate(() => {
    Math.random = () => 0.99;
  });
  await preview.getByRole("radio", { name: "Useful", exact: true }).check();
  await expect(
    preview.getByRole("textbox", {
      name: "What helped you? — Useful",
      exact: true,
    }),
  ).toBeVisible();
  await expect.poll(() => fieldOrder(previewPage)).toEqual(shuffled);
  await preview.getByRole("button", { name: "Close preview" }).click();

  async function publish() {
    await details.getByRole("button", { name: "Publish saved draft" }).click();
    await details
      .getByRole("combobox", { name: "Audience" })
      .selectOption("open");
    const publishing = page.waitForResponse((response) =>
      response.url().endsWith(endpoint + "/publish"),
    );
    await details.getByRole("button", { name: "Publish version" }).click();
    const result = await publishing;
    expect(result.status()).toBe(201);
    return result.json();
  }
  const first = await publish();
  expect(
    sql(
      `SELECT definition->'pages'->0->>'randomizeQuestions' FROM public.survey_versions WHERE id = '${first.id}'`,
    ),
  ).toBe("true");
  const mobile = await browser.newContext({
    baseURL,
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  await mobile.addInitScript(() => {
    Math.random = () => 0;
  });
  try {
    const respondent = await mobile.newPage();
    await respondent.goto("/respond/" + first.publicToken);
    const responding = respondent.getByRole("region", {
      name: collectionPage,
      exact: true,
    });
    await expect
      .poll(() => fieldOrder(responding))
      .toEqual(["suggestion", "rating", "sentence"]);
    await respondent.evaluate(() => {
      Math.random = () => 0.99;
    });
    const suggestion = responding.getByRole("textbox", {
      name: "A closing suggestion",
      exact: true,
    });
    await suggestion.fill("Keep the examples");
    await responding
      .getByRole("radio", { name: "Useful", exact: true })
      .check();
    await expect.poll(() => fieldOrder(responding)).toEqual(shuffled);
    await expect(suggestion).toHaveValue("Keep the examples");
    await responding
      .getByRole("textbox", { name: "What helped you? — Useful", exact: true })
      .fill("Practice");
    await responding
      .getByRole("textbox", { name: "A short introduction", exact: true })
      .fill("Student feedback");
    await respondent.getByRole("button", { name: "Submit response" }).tap();
    await expect(respondent.getByRole("status")).toHaveText(
      "Response submitted",
    );
    expect(
      JSON.parse(
        sql(
          `SELECT answers FROM public.responses WHERE survey_version_id = '${first.id}'`,
        ),
      ),
    ).toEqual([
      { questionId: "sentence", value: "Student feedback" },
      { questionId: "rating", value: "useful" },
      { questionId: "details", value: "Practice" },
      { questionId: "suggestion", value: "Keep the examples" },
    ]);

    await details.getByRole("button", { name: "View results" }).click();
    await expect(
      details.getByText("1 response", { exact: true }),
    ).toBeVisible();
    const exporting = page.waitForEvent("download");
    await details.getByRole("button", { name: "Export JASP CSV" }).click();
    const archive = unzipSync(
      await readFile((await (await exporting).path())!),
    );
    expect(strFromU8(archive["responses.csv"])).toBe(
      "first_sentence,workshop_rating,workshop_detail,suggestion\r\nStudent feedback,useful,Practice,Keep the examples\r\n",
    );

    await edit.click();
    await expect(randomize).toBeChecked();
    await randomize.uncheck();
    await details.getByRole("button", { name: "Save edits" }).click();
    await expect(edit).toBeVisible();
    const second = await publish();
    expect(first.id).not.toBe(second.id);
    await respondent.goto("/respond/" + second.publicToken);
    await responding
      .getByRole("radio", { name: "Useful", exact: true })
      .check();
    await expect.poll(() => fieldOrder(responding)).toEqual(authored);
    await respondent.goto("/respond/" + first.publicToken);
    await responding
      .getByRole("radio", { name: "Useful", exact: true })
      .check();
    await expect.poll(() => fieldOrder(responding)).toEqual(shuffled);
  } finally {
    await mobile.close();
  }
});
