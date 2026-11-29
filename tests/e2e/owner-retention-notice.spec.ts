import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import { expect, test } from "@playwright/test";
import { liveQuizFixture } from "../fixtures/live-quiz.ts";

test("a workspace owner opens a retention notice and downloads the survey export", async ({
  page,
}) => {
  const {
    api,
    owner,
    ownerToken,
    sql,
    retentionPolicy,
    quizVersionId,
    publicToken,
  } = await liveQuizFixture(undefined, { Connection: "close" });
  const survey = sql(
    `SELECT survey_id FROM public.survey_versions WHERE id='${quizVersionId}'`,
  );
  sql(
    `UPDATE public.retention_policies SET notice_days=days_after_close WHERE id='${retentionPolicy}'`,
  );
  expect(
    (
      await api(
        "/public/s/" + publicToken + "/responses",
        "POST",
        {
          surveyVersionId: quizVersionId,
          answers: [{ questionId: "rating", value: "useful" }],
        },
        undefined,
        { "Idempotency-Key": randomUUID() },
      )
    ).status,
  ).toBe(201);
  expect(
    (await api("/surveys/" + survey + "/close", "POST", undefined, owner))
      .status,
  ).toBe(200);
  await page.goto("/");
  await page.getByLabel("Development session token").fill(ownerToken);
  await page.getByRole("button", { name: "Open workspace" }).click();
  const notice = page.getByRole("region", {
    name: "Retention notice for Workshop feedback",
  });
  await expect(notice).toContainText("Retention period ends");
  await notice
    .getByRole("button", { name: "Review survey and export" })
    .click();
  const details = page.getByRole("region", { name: "Saved survey details" });
  await details.getByRole("button", { name: "View results" }).click();
  const download = page.waitForEvent("download");
  await details.getByRole("button", { name: "Export JASP CSV" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("helpinsights-data.zip");
  const archive = unzipSync(await readFile((await file.path())!));
  expect(strFromU8(archive["responses.csv"])).toBe(
    "workshop_rating\r\nuseful\r\n",
  );
});
