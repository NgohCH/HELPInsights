import { expect, test, type Page } from "@playwright/test";
import { recoveryNoticeFixture } from "../fixtures/recovery-notice.ts";

test("operators acknowledge a recovery notice in Operations and see the same receipt after reload", async ({
  page,
}) => {
  const fixture = recoveryNoticeFixture();
  const { first, recoveryId, sql } = fixture;
  async function open(token: string) {
    await page.getByLabel("Development session token").fill(token);
    await page.getByRole("button", { name: "Open operations" }).click();
    await expect(
      page.getByRole("heading", { name: "Service health" }),
    ).toBeVisible();
  }
  await page.goto("/admin");
  await open(first.viewerToken);
  await expect(
    page.getByRole("region", { name: "Recovery notices" }),
  ).toHaveCount(0);
  await open(first.operatorToken);
  const inbox = page.getByRole("region", { name: "Recovery notices" });
  await expect(inbox).toBeVisible();
  const list = await page.request.get("/api/v1/me/notices", {
    headers: { Authorization: "Bearer " + first.operatorToken },
  });
  expect(list.status()).toBe(200);
  const notice = (await list.json()).find(
    ({ id }: { id: string }) => id === recoveryId,
  );
  const entry = inbox.getByRole("listitem").filter({
    has: page.locator('time[datetime="' + notice.createdAt + '"]'),
  });
  await expect(
    entry.getByText("Export worker database connection recovered"),
  ).toBeVisible();
  await entry.getByRole("button", { name: "Acknowledge" }).focus();
  await page.keyboard.press("Enter");
  const receipt = entry.getByRole("status");
  await expect(receipt).toHaveText("Acknowledged");
  await expect(receipt).toBeFocused();
  await expect(page.getByLabel("Development session token")).toHaveValue("");
  await page.reload();
  await open(first.operatorToken);
  await expect(entry.getByText("Acknowledged", { exact: true })).toBeVisible();
  await expect(entry.getByRole("button", { name: "Acknowledge" })).toHaveCount(
    0,
  );
  expect(
    sql(
      "SELECT count(*) FROM public.worker_recovery_receipts WHERE incident_id = '" +
        recoveryId +
        "'",
    ),
  ).toBe("1");
  await page.screenshot({
    path: test.info().outputPath("recovery-notices.png"),
    fullPage: true,
  });
});

test("signed University operators have independent notice receipts and public sessions cannot acknowledge", async ({
  page,
  browser,
  baseURL,
}) => {
  const { first, second, recoveryId, sql, workspace } = recoveryNoticeFixture();
  const primarySubject = "classroom-browser-host";
  const peerSubject = "unbound";
  const viewerSubject = "operations-viewer";
  sql(`INSERT INTO public.institutional_principal_bindings (issuer, subject, user_id) VALUES
      ('http://oidc-simulator:3002', '${primarySubject}', '${first.operator}'),
      ('http://oidc-simulator:3002', '${peerSubject}', '${second.operator}'),
      ('http://oidc-simulator:3002', '${viewerSubject}', '${first.viewer}')`);

  const noticePath = "/api/v1/me/notices";
  const acknowledgementPath = noticePath + "/" + recoveryId + "/acknowledge";
  const inbox = (target: Page) =>
    target.getByRole("region", { name: "Recovery notices" });
  async function signIn(target: Page, account: string) {
    await target.goto("/admin");
    await target
      .getByRole("link", { name: "Sign in with University account" })
      .click();
    await target.getByRole("button", { name: account, exact: true }).click();
    await expect(
      target.getByRole("heading", { name: "Service health" }),
    ).toBeVisible();
  }
  const peers = await browser.newContext({ baseURL });
  const viewerContext = await browser.newContext({ baseURL });
  const publicContext = await browser.newContext({ baseURL });
  try {
    await signIn(page, primarySubject);
    await expect(inbox(page)).toBeVisible();
    const own = await page.request.get(noticePath);
    expect(own.status()).toBe(200);
    const notice = (await own.json()).find(
      ({ id }: { id: string }) => id === recoveryId,
    );
    expect(notice).toMatchObject({ id: recoveryId, state: "open" });
    const selected = (target: Page) =>
      inbox(target)
        .getByRole("listitem")
        .filter({
          has: target.locator('time[datetime="' + notice.createdAt + '"]'),
        });
    const invalidOrigin = await page.request.post(acknowledgementPath, {
      headers: { Origin: "https://outside.example.test" },
    });
    expect(invalidOrigin.status()).toBe(403);
    await selected(page).getByRole("button", { name: "Acknowledge" }).click();
    await expect(
      selected(page).getByText("Acknowledged", { exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(
      selected(page).getByText("Acknowledged", { exact: true }),
    ).toBeVisible();

    const peer = await peers.newPage();
    await signIn(peer, peerSubject);
    await expect(
      selected(peer).getByRole("button", { name: "Acknowledge" }),
    ).toBeVisible();
    await selected(peer).getByRole("button", { name: "Acknowledge" }).click();
    await expect(
      selected(peer).getByText("Acknowledged", { exact: true }),
    ).toBeVisible();
    expect(
      sql(
        `SELECT count(DISTINCT operator_id) FROM public.worker_recovery_receipts WHERE incident_id = '${recoveryId}'`,
      ),
    ).toBe("2");

    const viewer = await viewerContext.newPage();
    await signIn(viewer, viewerSubject);
    expect((await viewer.request.get(noticePath)).status()).toBe(403);
    expect(
      (
        await viewer.request.post(acknowledgementPath, {
          headers: { Origin: new URL(viewer.url()).origin },
        })
      ).status(),
    ).toBe(403);
    await expect(inbox(viewer)).toHaveCount(0);

    const approver = sql(
      `SELECT user_id FROM public.workspace_memberships WHERE workspace_id = '${workspace}' AND role = 'owner'`,
    );
    sql(`INSERT INTO public.system_administrators (user_id) VALUES ('${approver}');
      INSERT INTO public.workspace_memberships (workspace_id, user_id, role) VALUES ('${workspace}', '${first.operator}', 'editor');
      INSERT INTO public.public_creator_approvals (issuer, subject, workspace_id, user_id, approved_by)
      VALUES ('http://public-oidc-simulator:3002', 'public-approved', '${workspace}', '${first.operator}', '${approver}')`);
    try {
      const publicPage = await publicContext.newPage();
      await publicPage.goto("/");
      await publicPage
        .getByRole("link", { name: "Sign in as an approved public creator" })
        .click();
      await publicPage
        .getByRole("button", { name: "public-approved", exact: true })
        .click();
      await expect(
        publicPage.getByText("Signed in as a public creator"),
      ).toBeVisible();
      await publicPage.goto("/admin");
      expect((await publicPage.request.get(noticePath)).status()).toBe(401);
      expect(
        (
          await publicPage.request.post(acknowledgementPath, {
            headers: { Origin: new URL(publicPage.url()).origin },
          })
        ).status(),
      ).toBe(401);
      await expect(inbox(publicPage)).toHaveCount(0);
    } finally {
      sql(`DELETE FROM public.public_creator_approvals WHERE workspace_id = '${workspace}';
        DELETE FROM public.system_administrators WHERE user_id = '${approver}'`);
    }
  } finally {
    await Promise.all([
      peers.close(),
      viewerContext.close(),
      publicContext.close(),
    ]);
    sql(`DELETE FROM public.institutional_principal_bindings
      WHERE issuer = 'http://oidc-simulator:3002' AND user_id IN ('${first.operator}', '${second.operator}', '${first.viewer}')`);
  }
});
