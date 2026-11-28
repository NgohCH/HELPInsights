import { expect, test } from "@playwright/test";
import { caseFixture } from "../fixtures/case-handoff.ts";

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});

test("a reviewer can review the queued synthetic Ticketing delivery after approval", async ({
  page,
}) => {
  const fixture = caseFixture();
  await page.goto("/");
  await page.getByRole("link", { name: "Synthetic case handoff" }).click();
  await page.getByLabel("Development session token").fill(fixture.token);
  await page.getByLabel("Survey ID", { exact: true }).fill(fixture.survey);
  await page.getByLabel("Survey version ID").fill(fixture.version);
  await page.getByLabel("Synthetic basis reference").fill(fixture.basisRef);
  await page.getByLabel("Category").selectOption("campus_facilities");
  await page.getByLabel("Priority").selectOption("normal");
  await page
    .getByRole("checkbox", { name: "I approve this synthetic handoff" })
    .check();
  const approval = page.waitForResponse(
    (response) =>
      response.url().endsWith(fixture.path) &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Approve and queue" }).click();
  const recorded = await approval;
  expect(recorded.status()).toBe(202);
  const receipt = await recorded.json();
  expect(receipt.status).toBe("queued");
  await expect(page.getByText("Handoff queued", { exact: true })).toBeVisible();

  const delivery = page.getByRole("region", { name: "Delivery status" });
  await expect(delivery).toBeVisible();
  await expect(
    delivery.getByText("Delivery queued", { exact: true }),
  ).toBeVisible();
  await expect(delivery.getByText(fixture.rawFixture)).toHaveCount(0);
  await expect(delivery.getByText(fixture.basisRef)).toHaveCount(0);
  await expect(page.getByLabel("Development session token")).toHaveValue("");
});
