import { createRequire } from "node:module";
import { expect, test, type Request } from "@playwright/test";
import { liveQuizFixture } from "../fixtures/live-quiz.ts";

const decodeQr: (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
) => { data: string } | null = createRequire(import.meta.url)("jsqr");

test("a live presenter shares a QR and a mobile guest confirms the same real room", async ({
  page,
  browser,
  baseURL,
}) => {
  const { ownerToken, quizVersionId, sql } = await liveQuizFixture();
  await page.goto("/live/host");
  await page.getByLabel("Development session token").fill(ownerToken);
  await page.getByLabel("Published quiz version ID").fill(quizVersionId);
  const created = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/v1/live-sessions") &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Open live lobby" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const { id, pin } = await response.json();
  expect(pin).toMatch(/^\d{8}$/);
  await expect(page.getByLabel("Join PIN")).toHaveText(pin);
  const showQr = page.getByRole("button", { name: "Show lobby QR code" });
  await expect(showQr).toBeVisible();
  await showQr.press("Enter");
  const image = page.getByRole("img", { name: "QR code for the live lobby" });
  await expect(image).toBeVisible();
  const { width, height, rgba } = await image.evaluate(
    (canvas: HTMLCanvasElement) => ({
      width: canvas.width,
      height: canvas.height,
      rgba: Array.from(
        canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height)
          .data,
      ),
    }),
  );
  const encoded = decodeQr(Uint8ClampedArray.from(rgba), width, height)?.data;
  expect(encoded).toBe(new URL("/live/join#pin=" + pin, baseURL).href);
  const downloading = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download lobby QR code" }).click();
  expect((await downloading).suggestedFilename()).toBe("lobby-qr.png");

  const mobile = await browser.newContext({
    baseURL,
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  try {
    const guest = await mobile.newPage();
    const requests: Request[] = [];
    guest.on("request", (request) => requests.push(request));
    await guest.goto(encoded!);
    await expect(guest).toHaveURL(new URL("/live/join", baseURL).href);
    const entry = guest.getByRole("textbox", { name: "Join PIN" });
    await expect(entry).toHaveValue(pin);
    expect(
      sql(
        `SELECT count(*) FROM public.live_participants WHERE session_id = '${id}'`,
      ),
    ).toBe("0");
    expect(requests.some((request) => request.url().includes(pin))).toBe(false);
    expect(
      requests.filter((request) =>
        request.url().endsWith("/live-sessions/join"),
      ),
    ).toHaveLength(0);

    const socketConnected = guest.waitForEvent("websocket", {
      predicate: (socket) =>
        socket.url().endsWith("/live-sessions/" + id + "/socket"),
    });
    const joining = guest.waitForResponse((entry) =>
      entry.url().endsWith("/live-sessions/join"),
    );
    await guest.getByRole("button", { name: "Join live lobby" }).tap();
    const admitted = await joining;
    expect(admitted.status()).toBe(200);
    expect(admitted.request().postDataJSON()).toEqual({ pin });
    const socket = await socketConnected;
    const frame = socket.waitForEvent("framereceived", {
      predicate: ({ payload }) =>
        JSON.parse(String(payload)).snapshot?.state === "running",
    });
    await expect(
      guest.getByRole("heading", { name: "Live Poll lobby" }),
    ).toBeVisible();
    expect(
      sql(
        `SELECT count(*) FROM public.live_participants WHERE session_id = '${id}'`,
      ),
    ).toBe("1");
    await page.getByRole("button", { name: "Start live poll" }).click();
    expect(JSON.parse(String((await frame).payload)).snapshot).toMatchObject({
      id,
      state: "running",
    });
    await expect(image).toHaveCount(0);
    await page.getByRole("button", { name: "End live poll" }).click();
    await expect(
      guest.getByRole("heading", { name: "Live Poll ended" }),
    ).toBeVisible();

    const late = await mobile.newPage();
    await late.goto(encoded!);
    await expect(late.getByRole("textbox", { name: "Join PIN" })).toHaveValue(
      pin,
    );
    const rejected = late.waitForResponse((entry) =>
      entry.url().endsWith("/live-sessions/join"),
    );
    await late.getByRole("button", { name: "Join live lobby" }).tap();
    expect((await rejected).status()).toBe(403);
    await expect(late.getByRole("alert")).toBeVisible();
    const malformedRequests: Request[] = [];
    late.on("request", (request) => malformedRequests.push(request));
    await late.goto("/live/join#pin=1e7");
    await expect(late).toHaveURL(new URL("/live/join", baseURL).href);
    await expect(late.getByRole("textbox", { name: "Join PIN" })).toHaveValue(
      "",
    );
    expect(
      malformedRequests.filter((request) =>
        request.url().endsWith("/live-sessions/join"),
      ),
    ).toHaveLength(0);
    expect(
      sql(
        `SELECT count(*) FROM public.live_participants WHERE session_id = '${id}'`,
      ),
    ).toBe("1");
  } finally {
    await mobile.close();
  }
});
