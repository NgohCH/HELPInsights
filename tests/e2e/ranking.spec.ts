import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { surveyFixture } from "../fixtures/survey.ts";

type SavedRanking = {
  id: string;
  code: string;
  options: Array<{ code: string; label: string }>;
};

test("saved Ranking uses explicit keyboard and mobile positions and exports the published labels", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const { workspace, ownerToken, retentionPolicy, sql } = surveyFixture();
  const headers = { Authorization: "Bearer " + ownerToken };
  const title = "Synthetic facility priorities";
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
    type.getByRole("option", { name: "Ranking", exact: true }),
  ).toHaveCount(1);
  await type.selectOption("ranking");
  await details
    .getByRole("button", { name: "Add question", exact: true })
    .click();
  const question = details.getByRole("group", {
    name: "Question 1",
    exact: true,
  });
  await question.getByLabel("Question wording").fill("Rank the facilities");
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

  const readDraft = (): SavedRanking =>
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
  const positions = [1, 2, 3].map((rank) =>
    preview.getByRole("combobox", { name: "Rank " + rank, exact: true }),
  );
  await expect(preview.getByRole("combobox")).toHaveCount(3);
  for (const control of positions) await expect(control).toHaveValue("");
  await positions[0].focus();
  await page.keyboard.press("End");
  await expect(positions[0]).toHaveValue(saved.options[2].code);
  await positions[1].selectOption({ label: "Gym" });
  await positions[2].selectOption({ label: "Quiet library" });
  await preview.getByRole("button", { name: "Check preview answer" }).click();
  await expect(preview.getByRole("status")).toHaveText(
    "Preview answer checked",
  );
  await preview.getByRole("button", { name: "Close preview" }).click();

  await details.getByRole("button", { name: "Publish saved draft" }).click();
  await details
    .getByRole("combobox", { name: "Audience", exact: true })
    .selectOption("open");
  const publishing = page.waitForResponse((reply) =>
    reply.url().endsWith(endpoint + "/publish"),
  );
  await details.getByRole("button", { name: "Publish version" }).click();
  const publication = await publishing;
  expect(publication.status()).toBe(201);
  const { id: versionId } = await publication.json();
  const link = details.getByRole("link", { name: "Open new respondent link" });
  await expect(link).toBeVisible();

  const mobile = await browser.newContext({
    baseURL,
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  try {
    const responder = await mobile.newPage();
    await responder.goto((await link.getAttribute("href"))!);
    await responder
      .getByRole("combobox", { name: "Rank 1", exact: true })
      .selectOption({ label: "Café" });
    await responder
      .getByRole("combobox", { name: "Rank 2", exact: true })
      .selectOption({ label: "Gym" });
    await responder
      .getByRole("combobox", { name: "Rank 3", exact: true })
      .selectOption({ label: "Quiet library" });
    await responder.getByRole("button", { name: "Submit response" }).tap();
    await expect(responder.getByRole("status")).toHaveText(
      "Response submitted",
    );
  } finally {
    await mobile.close();
  }
  const orderedCodes = [
    saved.options[2].code,
    saved.options[0].code,
    saved.options[1].code,
  ];
  expect(
    JSON.parse(
      sql(
        `SELECT answers FROM public.responses WHERE survey_version_id = '${versionId}'`,
      ),
    ),
  ).toEqual([{ questionId: saved.id, value: orderedCodes }]);

  await edit.click();
  await question.getByLabel("Option 2 wording").fill("Library study space");
  await question
    .getByRole("button", { name: "Add option", exact: true })
    .click();
  await question.getByLabel("Option 4 wording").fill("Outdoor courtyard");
  await save.click();
  await expect(edit).toBeVisible();

  await details.getByRole("button", { name: "Publish saved draft" }).click();
  await details
    .getByRole("combobox", { name: "Audience", exact: true })
    .selectOption("open");
  const republishing = page.waitForResponse((reply) =>
    reply.url().endsWith(endpoint + "/publish"),
  );
  await details.getByRole("button", { name: "Publish version" }).click();
  const newer = await republishing;
  expect(newer.status()).toBe(201);
  const { id: newerId } = await newer.json();
  expect(newerId).not.toBe(versionId);
  const reportingVersion = details.getByRole("combobox", {
    name: "Reporting publication",
  });
  await expect(reportingVersion).toHaveValue(newerId);
  await reportingVersion.selectOption(versionId);
  await details.getByRole("button", { name: "View results" }).click();
  await expect(details.getByText("1 response", { exact: true })).toBeVisible();
  const exporting = page.waitForEvent("download");
  await details.getByRole("button", { name: "Export JASP CSV" }).click();
  const destination = test.info().outputPath("ranking.zip");
  await (await exporting).saveAs(destination);
  const archive = unzipSync(await readFile(destination));
  const positionCodes = [1, 2, 3].map((rank) => saved.code + "__rank_" + rank);
  expect(strFromU8(archive["responses.csv"])).toBe(
    positionCodes.join(",") + "\r\n" + orderedCodes.join(",") + "\r\n",
  );
  expect(JSON.parse(strFromU8(archive["manifest.json"]))).toMatchObject({
    surveyVersionId: versionId,
    columns: positionCodes,
  });
  expect(strFromU8(archive["codebook.csv"])).toContain(
    `${positionCodes[2]},${saved.id},Rank the facilities,nominal,${saved.options[1].code},Quiet library,blank,${versionId}`,
  );
});
