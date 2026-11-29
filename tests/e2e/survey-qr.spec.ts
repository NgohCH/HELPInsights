import { readFile } from "node:fs/promises";
import {
  expect,
  test,
  type Browser,
  type Page,
  type Request,
} from "@playwright/test";
import { createRequire } from "node:module";
import { definition, surveyFixture } from "../fixtures/survey.ts";

const jsQR: (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
) => { data: string } | null = createRequire(import.meta.url)("jsqr");

test("a public publication QR opens the pinned mobile survey and stops on closure", async ({
  page,
  browser,
  baseURL,
}) => {
  await verifyPublicQr(page, browser, baseURL, false);
});
test("a capped survey QR admits one mobile response and refuses the next scan", async ({
  page,
  browser,
  baseURL,
}) => {
  await verifyPublicQr(page, browser, baseURL, true);
});

async function verifyPublicQr(
  page: Page,
  browser: Browser,
  baseURL: string | undefined,
  limited: boolean,
) {
  const { workspace, ownerToken, retentionPolicy, sql } = surveyFixture();
  const headers = { Authorization: "Bearer " + ownerToken };
  const created = await page.request.post("/api/v1/surveys", {
    headers,
    data: {
      workspaceId: workspace,
      retentionPolicyId: retentionPolicy,
      title: definition.title,
      privacyMode: "anonymous",
    },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const endpoint = "/api/v1/surveys/" + id;
  const saved = await page.request.put(endpoint + "/draft", {
    headers: { ...headers, "If-Match": created.headers().etag },
    data: definition,
  });
  expect(saved.status()).toBe(200);

  await page.goto("/");
  await page.getByLabel("Development session token").fill(ownerToken);
  await page.getByRole("button", { name: "Open workspace" }).click();
  await page.getByRole("button", { name: "Open " + definition.title }).click();
  const details = page.getByRole("region", {
    name: "Saved survey details",
  });
  const showQr = details.getByRole("button", {
    name: "Show survey QR code",
  });
  await expect(showQr).toHaveCount(0);
  await details.getByRole("button", { name: "Publish saved draft" }).click();
  await details
    .getByRole("combobox", { name: "Audience" })
    .selectOption("open");
  if (limited)
    await details.getByLabel("Response limit", { exact: true }).fill("1");
  const traffic: Request[] = [];
  page.on("request", (request) => traffic.push(request));
  const publishing = page.waitForResponse((response) =>
    response.url().endsWith(endpoint + "/publish"),
  );
  await details.getByRole("button", { name: "Publish version" }).click();
  const published = await publishing;
  expect(published.status()).toBe(201);
  const version = await published.json();
  const link = details.getByRole("link", {
    name: "Open new respondent link",
  });
  await expect(link).toHaveAttribute("href", "/respond/" + version.publicToken);
  const expectedUrl = new URL("/respond/" + version.publicToken, baseURL).href;

  await showQr.focus();
  await showQr.press("Enter", { timeout: 5000 });
  const code = details.getByRole("img", {
    name: "QR code for the survey link",
  });
  await expect(code).toBeVisible();
  const displayed = await code.evaluate((element: HTMLCanvasElement) => {
    const { width, height } = element;
    return {
      width,
      height,
      rgba: Array.from(
        element.getContext("2d")!.getImageData(0, 0, width, height).data,
      ),
    };
  });
  expect(
    jsQR(
      Uint8ClampedArray.from(displayed.rgba),
      displayed.width,
      displayed.height,
    )?.data,
  ).toBe(expectedUrl);

  const downloading = page.waitForEvent("download");
  await details.getByRole("link", { name: "Download survey QR code" }).click();
  const downloaded = await downloading;
  expect(downloaded.suggestedFilename()).toBe("survey-qr.png");
  const png = await readFile((await downloaded.path())!);
  const exported = await page.evaluate(async (bytes) => {
    const image = await createImageBitmap(
      new Blob([Uint8Array.from(bytes)], { type: "image/png" }),
    );
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    image.close();
    return {
      width: canvas.width,
      height: canvas.height,
      rgba: Array.from(
        context.getImageData(0, 0, canvas.width, canvas.height).data,
      ),
    };
  }, Array.from(png));
  const decoded = jsQR(
    Uint8ClampedArray.from(exported.rgba),
    exported.width,
    exported.height,
  );
  expect(decoded?.data).toBe(expectedUrl);
  expect(
    traffic
      .filter((request) => {
        if (!/^https?:/.test(request.url())) return false;
        return (
          new URL(request.url()).origin !== new URL(expectedUrl).origin ||
          request.url().includes(version.publicToken) ||
          request.postData()?.includes(version.publicToken)
        );
      })
      .map((request) => new URL(request.url()).origin),
  ).toEqual([]);

  const mobile = await browser.newContext({
    baseURL,
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  try {
    const respondent = await mobile.newPage();
    await respondent.goto(decoded!.data);
    await respondent
      .getByRole("radio", { name: "Useful", exact: true })
      .check();
    await respondent.getByRole("button", { name: "Submit response" }).tap();
    await expect(respondent.getByRole("status")).toHaveText(
      "Response submitted",
    );
    expect(
      JSON.parse(
        sql(
          "SELECT jsonb_agg(answers) FROM public.responses WHERE survey_version_id = '" +
            version.id +
            "'",
        ),
      ),
    ).toEqual([[{ questionId: "rating", value: "useful" }]]);

    if (limited) {
      const laterGuest = await browser.newContext({
        baseURL,
        isMobile: true,
        hasTouch: true,
      });
      try {
        const later = await laterGuest.newPage();
        await later.goto(decoded!.data);
        await later
          .getByRole("radio", { name: "Not useful", exact: true })
          .check();
        const submission = later.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            response.url().endsWith("/responses"),
        );
        await later.getByRole("button", { name: "Submit response" }).tap();
        expect((await submission).status()).toBe(409);
        await expect(later.getByRole("alert")).toHaveText(
          "This survey has reached its response limit",
        );
        expect(
          sql(
            "SELECT count(*) FROM public.responses WHERE survey_version_id = '" +
              version.id +
              "'",
          ),
        ).toBe("1");
      } finally {
        await laterGuest.close();
      }
    }
    await details
      .getByRole("button", { name: "End response collection" })
      .click();
    await details
      .getByRole("button", { name: "Confirm end of collection" })
      .click();
    await expect(details.getByRole("status")).toHaveText(
      "Response collection ended",
    );
    await expect(code).toHaveCount(0);
    await respondent.goto(decoded!.data);
    await expect(
      respondent.getByRole("button", { name: "Submit response" }),
    ).toHaveCount(0);
    await expect(respondent.getByRole("alert")).toBeVisible();
  } finally {
    await mobile.close();
  }
}
