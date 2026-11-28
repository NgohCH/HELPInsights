import { expect, test, type Page } from "@playwright/test";
import {
  caseFixture,
  fixtureTicketRequest,
  pauseTicketingRelay,
} from "../fixtures/case-handoff.ts";

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});

async function recordCase(page: Page, fixture: ReturnType<typeof caseFixture>) {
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
  const approving = page.waitForResponse(
    (response) =>
      response.url().endsWith(fixture.path) &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Approve and queue" }).click();
  const recorded = await approving;
  expect(recorded.status()).toBe(202);
  const receipt = await recorded.json();
  expect(receipt.status).toBe("queued");
  await expect(page.getByText("Handoff queued", { exact: true })).toBeVisible();
  return receipt as { eventId: string };
}

test("a reviewer can review the queued synthetic Ticketing delivery after approval", async ({
  page,
}) => {
  const fixture = caseFixture();
  const resume = pauseTicketingRelay(fixture.stack);
  try {
    await recordCase(page, fixture);
    const delivery = page.getByRole("region", { name: "Delivery status" });
    await expect(delivery).toBeVisible();
    await expect(
      delivery.getByText("Delivery queued", { exact: true }),
    ).toBeVisible();
    await expect(delivery.getByText(fixture.rawFixture)).toHaveCount(0);
    await expect(delivery.getByText(fixture.basisRef)).toHaveCount(0);
    await expect(page.getByLabel("Development session token")).toHaveValue("");
  } finally {
    resume();
  }
});

test("a reviewer approves and follows a real synthetic ticket through acknowledgement and closure", async ({
  page,
}) => {
  const fixture = caseFixture();
  const receipt = await recordCase(page, fixture);
  const delivery = page.getByRole("region", { name: "Delivery status" });
  await expect(
    delivery.getByText("Ticket open", { exact: true }),
  ).toBeVisible();
  const reference = (
    await delivery.getByText(/^Ticket reference /).innerText()
  ).slice("Ticket reference ".length);
  expect(reference).toMatch(/^[0-9a-f-]{36}$/);
  expect(
    fixtureTicketRequest(fixture.stack, "/tickets/by-event/" + receipt.eventId),
  ).toEqual({
    status: 200,
    body: { id: reference, status: "open", revision: 1 },
  });
  for (const [index, status] of [
    "acknowledged",
    "resolved",
    "closed",
  ].entries()) {
    const advanced = fixtureTicketRequest(
      fixture.stack,
      "/_fixture/tickets/" + reference + "/status",
      {
        status,
        expectedRevision: index + 1,
      },
    );
    expect(advanced).toEqual({
      status: 200,
      body: { id: reference, status, revision: index + 2 },
    });
    await expect(
      delivery.getByText("Ticket " + status, { exact: true }),
    ).toBeVisible();
  }
  expect(
    fixture.sql(`
    SELECT e.status || '|' || d.state || '|' || d.ticket_status || '|' || d.status_revision
    FROM public.case_handoff_events e JOIN public.synthetic_case_deliveries d USING (event_id)
    WHERE e.event_id = '${receipt.eventId}'
  `),
  ).toBe("queued|delivered|closed|4");
  await expect(delivery.getByText(fixture.rawFixture)).toHaveCount(0);
  await expect(delivery.getByText(fixture.basisRef)).toHaveCount(0);
});
