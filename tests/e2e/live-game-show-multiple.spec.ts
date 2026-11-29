import { expect, test, type Page, type WebSocket } from "@playwright/test";
import { liveQuizFixture, twoQuestionGame } from "../fixtures/live-quiz.ts";

type Frame = {
  socket: WebSocket;
  snapshot: {
    id: string;
    state: string;
    hasVoted?: boolean;
    scoresReleased?: boolean;
    question?: { id: string; open: boolean; closesAt?: string };
  };
};

function gameFrames(page: Page) {
  const frames: Frame[] = [];
  page.on("websocket", (socket) => {
    if (!/\/live-sessions\/[\da-f-]+\/socket$/.test(socket.url())) return;
    socket.on("framereceived", ({ payload }) => {
      const { snapshot } = JSON.parse(String(payload));
      if (snapshot) frames.push({ socket, snapshot });
    });
  });
  return frames;
}

async function requireFrame(
  frames: Frame[],
  wanted: (frame: Frame) => boolean,
) {
  await expect.poll(() => frames.some(wanted)).toBe(true);
  return frames.find(wanted)!;
}

test("a signed presenter times two questions and a mobile guest reads their private score after restart", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(150_000);
  const { stack, sql, workspace, quizVersionId } =
    await liveQuizFixture(twoQuestionGame);
  const ownerId = sql(
    `SELECT user_id FROM public.workspace_memberships WHERE workspace_id = '${workspace}' AND role = 'owner'`,
  );
  const issuer = "http://oidc-simulator:3002";
  const subject = "classroom-browser-host";
  sql(
    `INSERT INTO public.institutional_principal_bindings (issuer, subject, user_id) VALUES ('${issuer}', '${subject}', '${ownerId}')`,
  );
  const mobile = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    await page.goto("/");
    await page
      .getByRole("link", { name: "Sign in with University account" })
      .click();
    await page.getByRole("button", { name: subject, exact: true }).click();
    const surveys = page.getByRole("region", { name: "Workspace surveys" });
    await surveys
      .getByRole("button", {
        name: "Open " + twoQuestionGame.title,
        exact: true,
      })
      .click();
    const details = surveys.getByRole("region", {
      name: "Saved survey details",
    });
    const startSetup = details.getByRole("button", {
      name: "Present a Game Show",
      exact: true,
    });
    await expect(startSetup).toBeVisible();
    await startSetup.press("Enter");
    const [first, second] = twoQuestionGame.pages[0].questions;
    const firstSetup = page.getByRole("group", {
      name: first.title,
      exact: true,
    });
    const secondSetup = page.getByRole("group", {
      name: second.title,
      exact: true,
    });
    await firstSetup
      .getByRole("combobox", { name: "Correct answer", exact: true })
      .selectOption({ label: "Useful" });
    await firstSetup
      .getByRole("spinbutton", { name: "Answer time in seconds", exact: true })
      .fill("90");
    await secondSetup
      .getByRole("combobox", { name: "Correct answer", exact: true })
      .selectOption({ label: "Main room" });
    await secondSetup
      .getByRole("spinbutton", { name: "Answer time in seconds", exact: true })
      .fill("120");
    const hostFrames = gameFrames(page);
    const opening = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/live-sessions") &&
        response.request().method() === "POST",
    );
    await page
      .getByRole("button", { name: "Open live lobby", exact: true })
      .click();
    const created = await opening;
    expect(created.status()).toBe(201);
    const { id: room, pin, quizVersionId: pinned } = await created.json();
    expect(pin).toMatch(/^\d{8}$/);
    expect(pinned).toBe(quizVersionId);

    const guest = await mobile.newPage();
    const guestFrames = gameFrames(guest);
    await guest.goto("/live/join");
    await guest.getByLabel("Join PIN").fill(pin);
    await guest.getByRole("button", { name: "Join live lobby" }).tap();
    await expect(
      guest.getByRole("heading", { name: "Game Show lobby" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Start game", exact: true }).click();
    await page
      .getByRole("button", { name: "Open first question", exact: true })
      .click();
    const firstHost = await requireFrame(
      hostFrames,
      ({ snapshot }) =>
        snapshot.id === room &&
        snapshot.question?.id === first.id &&
        snapshot.question.open,
    );
    const firstGuest = await requireFrame(
      guestFrames,
      ({ snapshot }) =>
        snapshot.id === room &&
        snapshot.question?.id === first.id &&
        snapshot.question.open,
    );
    const deadline = firstHost.snapshot.question?.closesAt;
    expect(deadline).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(firstGuest.snapshot.question?.closesAt).toBe(deadline);
    const nextQuestion = page.getByRole("button", {
      name: "Next question",
      exact: true,
    });
    await expect
      .poll(() =>
        nextQuestion.evaluateAll((buttons) =>
          buttons.some(
            (button) => button instanceof HTMLButtonElement && !button.disabled,
          ),
        ),
      )
      .toBe(false);
    await guest.getByRole("radio", { name: "Useful", exact: true }).tap();
    await guest
      .getByRole("button", { name: "Submit answer", exact: true })
      .tap();
    await expect(
      guest.getByText("Answer received", { exact: true }),
    ).toBeVisible();

    stack.compose("restart", "app");
    stack.compose("up", "-d", "--wait", "--wait-timeout", "35", "app");
    expect(stack.baseUrl(), "same loopback origin after app restart").toBe(
      baseURL,
    );
    await requireFrame(
      hostFrames,
      ({ socket, snapshot }) =>
        socket !== firstHost.socket &&
        snapshot.id === room &&
        snapshot.question?.id === first.id &&
        snapshot.question.closesAt === deadline,
    );
    await requireFrame(
      guestFrames,
      ({ socket, snapshot }) =>
        socket !== firstGuest.socket &&
        snapshot.id === room &&
        snapshot.question?.id === first.id &&
        snapshot.question.closesAt === deadline &&
        snapshot.hasVoted === true,
    );
    await expect(
      guest.getByText("Answer received", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Close question", exact: true })
      .click();
    await nextQuestion.click();
    const secondGuest = await requireFrame(
      guestFrames,
      ({ snapshot }) =>
        snapshot.id === room &&
        snapshot.question?.id === second.id &&
        snapshot.question.open,
    );
    expect(secondGuest.snapshot.question?.closesAt).not.toBe(deadline);
    expect(secondGuest.snapshot.hasVoted).toBe(false);
    await guest.getByRole("radio", { name: "Main room", exact: true }).tap();
    await guest
      .getByRole("button", { name: "Submit answer", exact: true })
      .tap();
    await expect(
      guest.getByText("Answer received", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Close question", exact: true })
      .click();
    await page.getByRole("button", { name: "End game", exact: true }).click();
    await requireFrame(
      hostFrames,
      ({ snapshot }) => snapshot.id === room && snapshot.state === "ended",
    );
    const endedGuest = await requireFrame(
      guestFrames,
      ({ snapshot }) => snapshot.id === room && snapshot.state === "ended",
    );
    const release = page.getByRole("button", {
      name: "Release scores",
      exact: true,
    });
    await expect(release).toBeVisible();
    const readScore = guest.getByRole("button", {
      name: "View my score",
      exact: true,
    });
    await readScore.tap();
    await expect(guest.getByRole("alert")).toHaveText(
      "Scores have not been released",
    );
    await expect(guest.getByText(/Your score is/)).toHaveCount(0);

    await page.reload();
    const resume = page.getByRole("button", {
      name: "Resume live presentation",
    });
    await expect(resume).toBeVisible();
    await resume.click();
    await expect(release).toBeVisible();
    await release.press("Enter");
    await expect(
      page.getByText("Scores released", { exact: true }),
    ).toBeVisible();
    const releasedHost = await requireFrame(
      hostFrames,
      ({ snapshot }) =>
        snapshot.id === room &&
        snapshot.state === "ended" &&
        snapshot.scoresReleased === true,
    );
    const lastDeadline = secondGuest.snapshot.question?.closesAt;
    expect(releasedHost.snapshot.question?.closesAt).toBe(lastDeadline);
    await expect(guest.getByText(/Your score is/)).toHaveCount(0);

    stack.compose("restart", "app");
    stack.compose("up", "-d", "--wait", "--wait-timeout", "35", "app");
    expect(
      stack.baseUrl(),
      "same loopback origin after score release restart",
    ).toBe(baseURL);
    await requireFrame(
      hostFrames,
      ({ socket, snapshot }) =>
        socket !== releasedHost.socket &&
        snapshot.id === room &&
        snapshot.scoresReleased === true,
    );
    await requireFrame(
      guestFrames,
      ({ socket, snapshot }) =>
        socket !== endedGuest.socket &&
        snapshot.id === room &&
        snapshot.state === "ended" &&
        snapshot.question?.closesAt === lastDeadline,
    );
    await expect(guest.getByText(/Your score is/)).toHaveCount(0);
    const reading = guest.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
        "/api/v1/live-sessions/" + room + "/results",
    );
    await readScore.tap();
    const result = await reading;
    expect(result.status()).toBe(200);
    expect(result.headers()["cache-control"]).toBe("no-store");
    expect(await result.json()).toEqual({ points: 2000 });
    await expect(
      guest.getByText("Your score is 2000 points", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/Your score is|Leaderboard/)).toHaveCount(0);
    await expect(release).toHaveCount(0);
    expect(
      guestFrames.every(
        ({ snapshot }) => snapshot.scoresReleased === undefined,
      ),
    ).toBe(true);
    for (const frames of [hostFrames, guestFrames]) {
      expect(
        JSON.stringify(frames.map(({ snapshot }) => snapshot)),
      ).not.toMatch(
        /"(?:correctOptionCode|correct_option_code|scoring|points|score|yourScore|leaderboard|results|turnout|ruleVersion|acceptedAt|idempotencyKey|participantToken|participants)":/,
      );
    }
    expect(
      sql(
        `SELECT question_id, option_code, points, rule_version FROM public.live_game_attempts WHERE session_id = '${room}' ORDER BY question_id`,
      ),
    ).toBe("rating|useful|1000|accuracy_v1\nvenue|not_useful|1000|accuracy_v1");
    expect(
      sql(
        `SELECT (scores_released_at IS NOT NULL)::text FROM public.live_game_rules WHERE session_id = '${room}'`,
      ),
    ).toBe("true");
    await page.reload();
    await expect(
      page.getByRole("region", { name: "Workspace surveys" }),
    ).toBeVisible();
    await expect(resume).toHaveCount(0);
  } finally {
    await mobile.close();
    sql(
      `DELETE FROM public.institutional_principal_bindings WHERE issuer = '${issuer}' AND subject = '${subject}' AND user_id = '${ownerId}'`,
    );
  }
});
