import { expect, test } from "@playwright/test";
import { liveQuizFixture } from "../fixtures/live-quiz.ts";

test("an open live lobby hides an expired PIN and QR while real PostgreSQL refuses admission", async ({
  page,
}) => {
  const { ownerToken, quizVersionId, sql } = await liveQuizFixture();
  await page.clock.install();
  await page.goto("/live/host");
  await page.getByLabel("Development session token").fill(ownerToken);
  await page.getByLabel("Published quiz version ID").fill(quizVersionId);
  const opening = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/v1/live-sessions") &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Open live lobby" }).click();
  const response = await opening;
  expect(response.status()).toBe(201);
  const { id, pin, pinExpiresAt } = await response.json();
  const pinOutput = page.getByLabel("Join PIN", { exact: true });
  await expect(pinOutput).toHaveText(pin);
  await page.getByRole("button", { name: "Show lobby QR code" }).click();
  const image = page.getByRole("img", { name: "QR code for the live lobby" });
  await expect(image).toBeVisible();
  const shown = page.getByRole("link", { name: "Download lobby QR code" });
  await expect(shown).toBeVisible();

  const serverState = sql(`UPDATE public.live_sessions
    SET pin_expires_at = clock_timestamp() - interval '1 second'
    WHERE id = '${id}'
    RETURNING state, pin_expires_at <= clock_timestamp()`);
  expect(serverState).toBe("lobby|t");
  const joining = await page.request.post("/api/v1/live-sessions/join", {
    data: { pin },
  });
  expect(joining.status()).toBe(403);
  expect(
    sql(
      `SELECT count(*) FROM public.live_participants WHERE session_id = '${id}'`,
    ),
  ).toBe("0");

  const remaining =
    Date.parse(pinExpiresAt) - (await page.evaluate(() => Date.now()));
  expect(remaining).toBeGreaterThan(0);
  await page.clock.fastForward(remaining + 1000);
  await expect(
    page.getByText("This lobby PIN has expired.", { exact: true }),
  ).toBeVisible();
  await expect(pinOutput).toHaveCount(0);
  await expect(image).toHaveCount(0);
  await expect(shown).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Show lobby QR code" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Open guest join page" }),
  ).toBeVisible();
});
