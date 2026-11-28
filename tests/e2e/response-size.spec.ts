import { expect, test } from "@playwright/test";
import { surveyFixture } from "../fixtures/survey.ts";

test("preview and public collection explain the combined UTF-8 limit and allow a shorter retry", async ({
  page,
  browser,
  baseURL,
}) => {
  const { workspace, ownerToken, retentionPolicy, sql } = surveyFixture();
  const title = "Synthetic multilingual feedback";
  const questions = Array.from({ length: 5 }, (_, index) => ({
    id: "text_" + (index + 1),
    code: "feedback_" + (index + 1),
    title: "Feedback " + (index + 1),
    type: "long_text",
    required: true,
  }));
  const headers = { Authorization: "Bearer " + ownerToken };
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
      pages: [{ id: "first", questions }],
    },
  });
  expect(saved.status()).toBe(200);
  await page.goto("/");
  await page.getByLabel("Development session token").fill(ownerToken);
  await page.getByRole("button", { name: "Open workspace" }).click();
  await page.getByRole("button", { name: "Open " + title }).click();
  const details = page.getByRole("region", { name: "Saved survey details" });
  await details.getByRole("button", { name: "Preview saved draft" }).click();
  const preview = page.getByRole("region", { name: "Draft preview" });
  const largeAnswer = "\u6821".repeat(5000);
  const message =
    "Your answers are too large to submit together. Shorten one or more text answers and try again.";
  for (const { title } of questions)
    await preview
      .getByRole("textbox", { name: title, exact: true })
      .fill(largeAnswer);
  await preview.getByRole("button", { name: "Check preview answer" }).click();
  await expect(preview.getByRole("alert")).toHaveText(message);
  await expect(preview.getByRole("status")).toHaveCount(0);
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

  const guest = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    const respondent = await guest.newPage();
    await respondent.goto((await link.getAttribute("href"))!);
    let posts = 0;
    respondent.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname.endsWith("/responses")
      )
        posts++;
    });
    for (const { title } of questions)
      await respondent
        .getByRole("textbox", { name: title, exact: true })
        .fill(largeAnswer);
    const submit = respondent.getByRole("button", { name: "Submit response" });
    await submit.click();
    await expect(respondent.getByRole("alert")).toHaveText(message);
    expect(posts).toBe(0);
    expect(
      sql(
        `SELECT count(*) FROM public.responses WHERE survey_version_id = '${version}'`,
      ),
    ).toBe("0");

    const shortened = respondent.getByRole("textbox", {
      name: "Feedback 5",
      exact: true,
    });
    await expect(shortened).toHaveValue(largeAnswer);
    await shortened.fill(largeAnswer.slice(0, 500));
    await submit.click();
    await expect(respondent.getByRole("status")).toHaveText(
      "Response submitted",
    );
    expect(posts).toBe(1);
    expect(
      sql(
        `SELECT jsonb_array_length(answers) FROM public.responses WHERE survey_version_id = '${version}'`,
      ),
    ).toBe("5");
  } finally {
    await guest.close();
  }
});
