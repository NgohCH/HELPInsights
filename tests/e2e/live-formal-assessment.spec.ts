import { expect, test, type Page } from "@playwright/test";
import { formalFixture } from "../fixtures/live-formal-assessment.ts";

const joinPath = "/live/assessment/join";
const universityIssuer = "http://oidc-simulator:3002";
const subjects = [
  "formal-browser-host",
  "formal-browser-first",
  "formal-browser-second",
  "formal-browser-other",
] as const;

async function signIn(page: Page, subject: (typeof subjects)[number]) {
  await page
    .getByRole("link", { name: "Sign in with University account" })
    .click();
  await page.getByRole("button", { name: subject, exact: true }).click();
}

function captureFormalTraffic(page: Page) {
  const snapshots: { released: boolean; payload: unknown }[] = [];
  const responses: Promise<{ released: boolean; payload: unknown }>[] = [];
  const messages: unknown[] = [];
  let released = false;
  page.on("websocket", (socket) => {
    if (!new URL(socket.url()).pathname.startsWith("/api/v1/live-assessments/"))
      return;
    socket.on("framereceived", ({ payload }) =>
      snapshots.push({ released, payload: JSON.parse(String(payload)) }),
    );
    socket.on("framesent", ({ payload }) =>
      messages.push(JSON.parse(String(payload))),
    );
  });
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    const formalResponse =
      path.startsWith("/api/v1/live-assessments/") ||
      path.endsWith("/formal-assessment-launch") ||
      (path === "/api/v1/live-sessions" &&
        response.request().method() === "POST");
    if (
      !formalResponse ||
      !response.headers()["content-type"]?.includes("application/json")
    )
      return;
    const afterRelease = released;
    responses.push(
      response
        .json()
        .then((payload: unknown) => ({ released: afterRelease, payload })),
    );
  });
  return {
    snapshots,
    responses,
    messages,
    release: () => {
      released = true;
    },
  };
}

test("a University presenter releases distinct private Formal scores and a signed learner rejoins the same attempt", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const title = "Synthetic Formal assessment workshop";
  const fixture = await formalFixture(title);
  const {
    sql,
    surveyId,
    version,
    policy,
    learnerId,
    ownerId,
    secondLearnerId,
    newerGrantId,
    stack,
  } = fixture;
  sql(`
    INSERT INTO public.institutional_principal_bindings (issuer, subject, user_id) VALUES
      ('${universityIssuer}', '${subjects[0]}', '${ownerId}'),
      ('${universityIssuer}', '${subjects[1]}', '${learnerId}'),
      ('${universityIssuer}', '${subjects[2]}', '${secondLearnerId}'),
      ('${universityIssuer}', '${subjects[3]}', '${newerGrantId}')
  `);
  const contextOptions = { baseURL, serviceWorkers: "block" as const };
  const contexts = await Promise.all([
    browser.newContext({
      ...contextOptions,
      isMobile: true,
      hasTouch: true,
      viewport: { width: 390, height: 844 },
    }),
    browser.newContext(contextOptions),
    browser.newContext(contextOptions),
    browser.newContext(contextOptions),
  ]);
  try {
    await page.goto("/");
    await signIn(page, subjects[0]);
    const hostWire = captureFormalTraffic(page);
    const saved = page.getByRole("region", { name: "Workspace surveys" });
    await saved
      .getByRole("button", { name: "Open " + title, exact: true })
      .click();
    const details = page.getByRole("region", { name: "Saved survey details" });
    await expect(details.getByText("Version 1", { exact: true })).toBeVisible();
    const launch = details.getByRole("button", {
      name: "Present Formal Assessment",
      exact: true,
    });
    await expect(launch).toBeVisible();
    await launch.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Formal Assessment setup" }),
    ).toBeFocused();
    await page
      .getByRole("group", { name: "How useful was the workshop?" })
      .getByLabel("Correct answer")
      .selectOption({ label: "Useful" });
    await page
      .getByRole("group", { name: "Which room should we use?" })
      .getByLabel("Correct answer")
      .selectOption({ label: "Not useful" });
    const opening = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/live-sessions") &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Open live lobby" }).click();
    const created = await opening;
    expect(created.status()).toBe(201);
    const { id, pin, quizVersionId } = await created.json();
    expect(quizVersionId).toBe(version.id);
    expect(id).toMatch(/^[a-f0-9-]{36}$/);
    expect(pin).toMatch(/^[0-9]{8}$/);
    const roomPath = "/live/assessment/" + id;
    const [first, second, repeat, other] = await Promise.all(
      contexts.map((context) => context.newPage()),
    );
    const firstWire = captureFormalTraffic(first);
    const secondWire = captureFormalTraffic(second);
    const repeatWire = captureFormalTraffic(repeat);
    const otherWire = captureFormalTraffic(other);
    const join = async (
      learner: Page,
      subject: (typeof subjects)[number],
      status = 200,
    ) => {
      await learner.goto(joinPath);
      await expect(learner.getByLabel("Join PIN")).toHaveCount(0);
      await signIn(learner, subject);
      await expect(learner).toHaveURL(new RegExp(joinPath + "$"));
      await learner.getByLabel("Join PIN").fill(pin);
      const joining = learner.waitForResponse((response) =>
        response.url().endsWith("/api/v1/live-assessments/join"),
      );
      await learner
        .getByRole("button", { name: "Join Formal Assessment" })
        .click();
      const response = await joining;
      expect(response.status()).toBe(status);
      return response.json();
    };
    const attempt = await join(first, subjects[1]);
    expect(await join(repeat, subjects[1])).toEqual(attempt);
    const secondAttempt = await join(second, subjects[2]);
    expect(secondAttempt.attemptId).not.toBe(attempt.attemptId);
    await join(other, subjects[3], 403);
    await expect(other.getByText("Assessment unavailable")).toBeVisible();

    for (const learner of [first, second, repeat]) {
      await expect(learner).toHaveURL(new RegExp(roomPath + "$"));
      await expect(
        learner.getByRole("heading", { name: "Formal Assessment lobby" }),
      ).toBeVisible();
    }
    for (const wire of [firstWire, secondWire, repeatWire]) {
      await expect.poll(() => wire.snapshots.length).toBeGreaterThan(0);
      expect(wire.messages).toContainEqual({ audience: "learner" });
    }
    await expect.poll(() => hostWire.snapshots.length).toBeGreaterThan(0);
    expect(hostWire.messages).toContainEqual({ audience: "host" });
    await page.getByRole("button", { name: "Start assessment" }).click();
    await page.getByRole("button", { name: "Open first question" }).click();
    const resume = page.getByRole("button", {
      name: "Resume Formal Assessment",
      exact: true,
    });
    async function reloadPresenter() {
      await Promise.all(hostWire.responses);
      await page.reload();
      await expect(resume).toBeVisible();
    }
    await expect(
      page.getByRole("button", { name: "Close question", exact: true }),
    ).toBeEnabled();
    await reloadPresenter();
    await resume.press("Enter");
    await expect(
      page.getByRole("button", { name: "Close question", exact: true }),
    ).toBeEnabled();
    const submit = async (learner: Page, choice: string, keyboard = false) => {
      const option = learner.getByRole("radio", { name: choice, exact: true });
      const send = learner.getByRole("button", { name: "Submit answer" });
      if (keyboard) {
        await option.focus();
        await expect(option).toBeFocused();
        await option.press("Space");
        await expect(option).toBeChecked();
        await send.press("Enter");
      } else {
        await option.check();
        await send.click();
      }
      await expect(learner.getByText("Answer received")).toBeVisible();
      await expect(learner.getByText(/Your score/)).toHaveCount(0);
    };
    await submit(first, "Useful", true);
    await submit(second, "Not useful");
    await expect(repeat.getByText("Answer received")).toBeVisible();
    await page.getByRole("button", { name: "Close question" }).click();
    await page.getByRole("button", { name: "Next question" }).click();
    await submit(repeat, "Not useful");
    await page.getByRole("button", { name: "Close question" }).click();
    await page.getByRole("button", { name: "End assessment" }).click();
    for (const learner of [first, second, repeat])
      await expect(
        learner.getByText("Results have not been released"),
      ).toBeVisible();

    await expect(
      page.getByRole("button", { name: "Release results", exact: true }),
    ).toBeEnabled();
    await reloadPresenter();
    const hostStorage = await page.evaluate(() => ({
      session: Object.entries(sessionStorage),
      local: Object.entries(localStorage),
    }));
    expect(hostStorage.session.map(([, value]) => value)).toEqual([id]);
    expect(hostStorage.local).toEqual([]);

    const learnerWorkspace = await contexts[1].newPage();
    try {
      await learnerWorkspace.addInitScript(([key, value]) => {
        sessionStorage.setItem(key, value);
      }, hostStorage.session[0]);
      const learnerProbe = learnerWorkspace.waitForResponse((response) =>
        new URL(response.url()).pathname.startsWith(
          "/api/v1/live-assessments/" + id,
        ),
      );
      await learnerWorkspace.goto("/");
      expect([403, 404]).toContain((await learnerProbe).status());
      await expect(
        learnerWorkspace.getByRole("button", {
          name: "Resume Formal Assessment",
          exact: true,
        }),
      ).toHaveCount(0);
    } finally {
      await learnerWorkspace.close();
    }

    const resuming = page.waitForEvent("websocket", (socket) =>
      new URL(socket.url()).pathname.endsWith(
        "/live-assessments/" + id + "/socket",
      ),
    );
    await resume.press("Enter");
    await resuming;
    await expect(
      page.getByRole("button", { name: "Release results", exact: true }),
    ).toBeEnabled();
    await expect(page.getByText(pin, { exact: true })).toHaveCount(0);

    for (const wire of [firstWire, secondWire, repeatWire, otherWire])
      wire.release();
    await page.getByRole("button", { name: "Release results" }).click();
    await expect(
      first.getByText("Your score: 2 of 2", { exact: true }),
    ).toBeVisible();
    await expect(
      repeat.getByText("Your score: 2 of 2", { exact: true }),
    ).toBeVisible();
    await expect(
      second.getByText("Your score: 0 of 2", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/Your score|Leaderboard/)).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() => ({
          session: Object.entries(sessionStorage),
          local: Object.entries(localStorage),
        })),
      )
      .toEqual({ session: [], local: [] });
    await Promise.all(hostWire.responses);
    await page.reload();
    await expect(
      page.getByRole("region", { name: "Workspace surveys" }),
    ).toBeVisible();
    await expect(resume).toHaveCount(0);

    await Promise.all(firstWire.responses);
    stack.compose("restart", "app");
    stack.compose("up", "-d", "--wait", "--wait-timeout", "35", "app");
    const reopening = first.waitForResponse((response) =>
      response.url().endsWith("/api/v1/live-assessments/" + id + "/attempt"),
    );
    const restartedOrigin = stack.baseUrl();
    expect(restartedOrigin, "loopback origin after the real app restart").toBe(
      baseURL,
    );
    await first.goto(restartedOrigin + roomPath);
    const sameAttempt = await reopening;
    expect(sameAttempt.status()).toBe(200);
    expect(await sameAttempt.json()).toEqual(attempt);
    await expect(
      first.getByText("Your score: 2 of 2", { exact: true }),
    ).toBeVisible();
    for (const [wire, points, peer] of [
      [firstWire, 2, secondAttempt.attemptId],
      [repeatWire, 2, secondAttempt.attemptId],
      [secondWire, 0, attempt.attemptId],
      [otherWire, undefined, attempt.attemptId],
      [hostWire, undefined, attempt.attemptId],
    ] as const) {
      const traffic = [
        ...wire.snapshots,
        ...(await Promise.all(wire.responses)),
      ];
      expect(traffic.length).toBeGreaterThan(0);
      for (const entry of traffic) {
        const encoded = JSON.stringify(entry.payload);
        expect(encoded).not.toContain(peer);
        if (wire !== hostWire) expect(encoded).not.toContain(pin);
        expect(encoded).not.toMatch(
          /"(?:correctOptionCode|participants|leaderboard|otherScores|participantToken|answerKey|ruleVersion)":/,
        );
        if (!entry.released || points === undefined) {
          expect(encoded).not.toMatch(/"(?:yourScore|points)":/);
        } else if (encoded.includes('"yourScore"')) {
          expect(encoded).toContain(JSON.stringify({ points, maximum: 2 }));
        }
      }
    }

    expect(
      await first.evaluate(() =>
        JSON.stringify({
          session: Object.entries(sessionStorage),
          local: Object.entries(localStorage),
        }),
      ),
    ).not.toMatch(
      new RegExp(
        pin + "|" + attempt.attemptId + "|" + learnerId + "|participantToken",
      ),
    );
    sql(`UPDATE public.university_eligibility_grants SET expires_at = now() - interval '1 second'
      WHERE policy_id = '${policy}' AND user_id = '${learnerId}'`);
    await first.reload();
    await expect(first.getByText("Assessment unavailable")).toBeVisible();
    expect(
      sql(
        `SELECT count(*) || '|' || count(DISTINCT attempt_id) FROM public.live_assessment_answers WHERE session_id = '${id}'`,
      ),
    ).toBe("3|2");
    expect(
      sql(
        `SELECT count(*) FROM public.responses WHERE survey_version_id = '${version.id}'`,
      ),
    ).toBe("0");
    expect(
      sql(
        `SELECT count(*) FROM public.live_sessions WHERE quiz_version_id = '${version.id}'`,
      ),
    ).toBe("1");
    expect(surveyId).toMatch(/^[a-f0-9-]{36}$/);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    sql(`DELETE FROM public.institutional_principal_bindings WHERE issuer = '${universityIssuer}'
      AND subject IN ('${subjects.join("','")}') AND user_id IN ('${ownerId}', '${learnerId}', '${secondLearnerId}', '${newerGrantId}')`);
  }
});
