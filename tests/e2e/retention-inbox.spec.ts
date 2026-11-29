import { readFile } from "node:fs/promises";
import { unzipSync, strFromU8 } from "fflate";
import { expect, test } from "@playwright/test";
import { retentionInboxFixture } from "../fixtures/retention-inbox.ts";

test("an owner reviews and exports a due survey off the catalogue's first page, then changes workspace", async ({
  page,
}, testInfo) => {
  const { workspace, outside, ownerToken, surveys, sql } =
    retentionInboxFixture();
  await page.goto("/");
  await page.getByLabel("Development session token").fill(ownerToken);
  await page.getByRole("button", { name: "Open workspace" }).click();
  await page
    .getByRole("combobox", { name: "Workspace", exact: true })
    .selectOption(workspace);
  await expect(
    page.getByRole("button", { name: "Open Due survey 1", exact: true }),
  ).toHaveCount(0);
  const inbox = page.getByRole("region", { name: "Due retention notices" });
  await inbox.getByRole("button", { name: "View due notices" }).click();
  await expect(inbox).toContainText("A hold protects this survey until");
  await inbox.getByRole("button", { name: "Next notices" }).focus();
  await page.keyboard.press("Enter");
  await expect(inbox.getByRole("listitem")).toHaveCount(2);
  await expect(inbox.getByRole("heading")).toBeFocused();
  const inboxImage = testInfo.outputPath("owner-due-notices.png");
  await inbox.screenshot({ path: inboxImage });
  await testInfo.attach("Owner due notices", {
    path: inboxImage,
    contentType: "image/png",
  });
  await inbox
    .getByRole("button", { name: "Review Student games night" })
    .click();
  const details = page.getByRole("region", { name: "Saved survey details" });
  await details.getByRole("button", { name: "View results" }).click();
  await expect(details.getByText("1 response", { exact: true })).toBeVisible();
  const exportImage = testInfo.outputPath("owner-survey-export.png");
  await details
    .getByRole("region", { name: "Response reporting" })
    .screenshot({ path: exportImage });
  await testInfo.attach("Owner survey export", {
    path: exportImage,
    contentType: "image/png",
  });
  const download = page.waitForEvent("download");
  await details.getByRole("button", { name: "Export JASP CSV" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("helpinsights-data.zip");
  const archive = unzipSync(await readFile((await file.path())!));
  expect(strFromU8(archive["responses.csv"])).toBe(
    "workshop_rating\r\nuseful\r\n",
  );
  await inbox.getByRole("button", { name: "Previous notices" }).click();
  await expect(inbox.getByRole("listitem")).toHaveCount(10);
  sql(`UPDATE public.owner_retention_notices SET due_at=now()+interval '1 day'
    WHERE survey_id IN ('${surveys[10]}','${surveys[11]}')`);
  await inbox.getByRole("button", { name: "Next notices" }).click();
  await expect(inbox.getByRole("status")).toHaveText(
    "No further retention notices are due on this page.",
  );
  await inbox.getByRole("button", { name: "Previous notices" }).click();
  await expect(inbox.getByRole("listitem")).toHaveCount(10);
  await page
    .getByRole("combobox", { name: "Workspace", exact: true })
    .selectOption(outside);
  await expect(details).toHaveCount(0);
  await inbox.getByRole("button", { name: "View due notices" }).click();
  await expect(inbox).toContainText(
    "No retention notices are due in this workspace.",
  );
  await expect(inbox.getByRole("listitem")).toHaveCount(0);
});
