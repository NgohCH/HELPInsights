import { expect, test, type Page, type WebSocket } from "@playwright/test";
import { firstLabel, secondLabel } from "../fixtures/answer-piping.ts";
import { definition } from "../fixtures/survey.ts";
import { liveQuizFixture } from "../fixtures/live-quiz.ts";

const liveSocket = (page: Page, room: string) =>
  page.waitForEvent("websocket", {
    predicate: (socket) =>
      socket.url().endsWith("/live-sessions/" + room + "/socket"),
  });

function liveFrames(socket: WebSocket) {
  const snapshots: Record<string, unknown>[] = [];
  socket.on("framereceived", ({ payload }) => {
    const { snapshot } = JSON.parse(String(payload));
    if (snapshot) snapshots.push(snapshot);
  });
  return snapshots;
}

test("a University presenter teaches an untimed classroom with private response feedback", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(75_000);
  const title = "Synthetic workshop classroom";
  const { sql, workspace, quizVersionId } = await liveQuizFixture({
    ...definition,
    title,
    pages: [
      {
        id: "classroom",
        questions: [
          {
            id: "workshop",
            code: "workshop_choice",
            title: "Which workshop did you attend?",
            type: "single_choice",
            required: true,
            options: [
              { code: "morning", label: firstLabel },
              { code: "afternoon", label: secondLabel },
            ],
          },
          {
            id: "repeat",
            code: "workshop_repeat",
            title: "Would you attend again?",
            type: "single_choice",
            required: true,
            options: [
              { code: "yes", label: "Yes" },
              { code: "no", label: "No" },
            ],
          },
        ],
      },
    ],
  });
  sql(`
    INSERT INTO public.institutional_principal_bindings (issuer, subject, user_id)
    SELECT 'http://oidc-simulator:3002', 'classroom-browser-host', user_id
    FROM public.workspace_memberships WHERE workspace_id = '${workspace}' AND role = 'owner';
  `);
  await page.goto("/");
  await page
    .getByRole("link", { name: "Sign in with University account" })
    .click();
  await page
    .getByRole("button", { name: "classroom-browser-host", exact: true })
    .click();
  const list = page.getByRole("region", { name: "Workspace surveys" });
  await list.getByRole("button", { name: "Open " + title }).click();
  const launch = list.getByRole("button", {
    name: "Present Classroom Learning",
  });
  await expect(launch).toBeVisible();
  await launch.focus();
  await page.keyboard.press("Enter");

  const scoring = page.getByRole("checkbox", {
    name: "Enable private scoring",
  });
  await expect(scoring).not.toBeChecked();
  await scoring.check();
  const firstQuestion = page.getByRole("group", {
    name: "Which workshop did you attend?",
  });
  const secondQuestion = page.getByRole("group", {
    name: "Would you attend again?",
  });
  const hint = "Check the workshop location.";
  const explanation = "The workshop moved to the afternoon.";
  await firstQuestion.getByLabel("Hint").fill(hint);
  await firstQuestion.getByLabel("Explanation").fill(explanation);
  await firstQuestion
    .getByLabel("Correct answer")
    .selectOption({ label: firstLabel });
  await secondQuestion
    .getByLabel("Correct answer")
    .selectOption({ label: "Yes" });
  const creating = page.waitForResponse(
    (response) =>
      response.url().endsWith("/live-sessions") &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Open live lobby" }).click();
  const response = await creating;
  expect(response.status()).toBe(201);
  const { id: room } = await response.json();
  const pin = await page.getByLabel("Join PIN").innerText();
  const mobile = await browser.newContext({
    baseURL,
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  const desktop = await browser.newContext({ baseURL });
  try {
    const join = async (guest: Page) => {
      await guest.goto("/live/join");
      await guest.getByLabel("Join PIN").fill(pin);
      const connecting = liveSocket(guest, room);
      await guest.getByRole("button", { name: "Join live lobby" }).click();
      const frames = liveFrames(await connecting);
      await expect(
        guest.getByRole("heading", { name: "Classroom Learning lobby" }),
      ).toBeVisible();
      return frames;
    };
    const correct = await mobile.newPage();
    const incorrect = await desktop.newPage();
    const correctFrames = await join(correct);
    const incorrectFrames = await join(incorrect);
    await page.getByRole("button", { name: "Start classroom" }).click();
    await page.getByRole("button", { name: "Open first question" }).click();
    await expect(
      correct.getByRole("radio", { name: firstLabel, exact: true }),
    ).toBeVisible();
    await expect(
      incorrect.getByRole("radio", { name: secondLabel, exact: true }),
    ).toBeVisible();
    await expect(correct.getByText(hint)).toHaveCount(0);
    await expect(correct.getByText(/Answers close at/)).toHaveCount(0);
    await page.getByRole("button", { name: "Show hint" }).click();
    await expect(correct.getByText(hint)).toBeVisible();
    await expect(incorrect.getByText(hint)).toBeVisible();
    await correct.getByRole("radio", { name: firstLabel, exact: true }).check();
    await incorrect
      .getByRole("radio", { name: secondLabel, exact: true })
      .check();
    for (const guest of [correct, incorrect]) {
      await guest.getByRole("button", { name: "Submit answer" }).click();
      await expect(guest.getByText("Answer received")).toBeVisible();
      await expect(guest.getByText(explanation)).toHaveCount(0);
      await expect(guest.getByText(/Your score/)).toHaveCount(0);
    }
    for (const frames of [correctFrames, incorrectFrames]) {
      expect(frames.length).toBeGreaterThan(0);
      expect(JSON.stringify(frames)).not.toContain(explanation);
      expect(JSON.stringify(frames)).not.toMatch(
        /correctOptionCode|leaderboard/,
      );
    }
    await page.getByRole("button", { name: "Close question" }).click();
    await page.getByRole("button", { name: "Reveal explanation" }).click();
    for (const guest of [correct, incorrect])
      await expect(guest.getByText(explanation)).toBeVisible();
    await expect(correct.getByText("Your score: 1")).toBeVisible();
    await expect(incorrect.getByText("Your score: 0")).toBeVisible();
    await expect(correct.getByText("Your score: 0")).toHaveCount(0);
    await expect(incorrect.getByText("Your score: 1")).toHaveCount(0);
    await mobile.setOffline(true);
    await expect(correct.getByRole("status")).toHaveText(
      "Reconnecting to the lobby",
    );
    const reconnecting = liveSocket(correct, room);
    await mobile.setOffline(false);
    await reconnecting;
    await expect(correct.getByText(explanation)).toBeVisible();
    await expect(correct.getByText("Your score: 1")).toBeVisible();
    await page.getByRole("button", { name: "Next question" }).click();
    await expect(correct.getByText("Would you attend again?")).toBeVisible();
    await expect(correct.getByText(explanation)).toHaveCount(0);
    await expect(correct.getByText("Your score: 1")).toHaveCount(0);
    expect(
      sql(`
      SELECT count(*) FROM public.live_poll_votes
      WHERE session_id = '${room}';
    `),
    ).toBe("2");
    expect(
      sql(`
      SELECT count(*) FROM public.responses WHERE survey_version_id = '${quizVersionId}';
    `),
    ).toBe("0");
  } finally {
    await Promise.all([mobile.close(), desktop.close()]);
  }
});
