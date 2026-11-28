import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import {
  publicCreatorIssuer,
  universityIssuer,
} from "../fixtures/signed-browser-proof.ts";
import { surveyFixture } from "../fixtures/survey.ts";

test("Admin Settings approves an existing public creator and revokes their signed-in browser", async ({
  page,
  browser,
  baseURL,
}) => {
  const { sql, workspace } = surveyFixture();
  const administrator = randomUUID();
  const creator = sql(
    `SELECT user_id FROM public.workspace_memberships WHERE workspace_id = '${workspace}'`,
  );
  const subject = "approval-public-ui";
  sql(`
    INSERT INTO public.users (id, display_name) VALUES ('${administrator}', 'Synthetic public creator administrator');
    INSERT INTO public.system_administrators (user_id) VALUES ('${administrator}');
    INSERT INTO public.institutional_principal_bindings (issuer, subject, user_id) VALUES
      ('${universityIssuer}', 'approval-admin-ui', '${administrator}'),
      ('${universityIssuer}', 'approval-member-ui', '${creator}');
  `);

  async function openSettings(target: Page, account: string) {
    await target.goto("/admin/settings");
    await target
      .getByRole("link", { name: "Sign in with University account" })
      .click();
    await target.getByRole("button", { name: account, exact: true }).click();
    await expect(target).toHaveURL(/\/admin\/settings$/);
  }

  await openSettings(page, "approval-admin-ui");
  await expect(
    page.getByRole("region", { name: "Integration clients" }),
  ).toBeVisible();
  const panel = page.getByRole("region", { name: "Public creator approvals" });
  await expect(panel).toBeVisible();

  const context = await browser.newContext({ baseURL });
  try {
    const publicCreator = await context.newPage();
    async function signInPublic() {
      await publicCreator.goto("/");
      await publicCreator
        .getByRole("link", { name: "Sign in as an approved public creator" })
        .click();
      await publicCreator
        .getByRole("button", { name: subject, exact: true })
        .click();
    }

    await openSettings(publicCreator, "approval-member-ui");
    await expect(publicCreator.getByRole("alert")).toHaveText(
      "System administrator access is required",
    );
    await expect(
      publicCreator.getByRole("region", { name: "Public creator approvals" }),
    ).toHaveCount(0);
    await context.clearCookies();
    await signInPublic();
    await expect(publicCreator.locator("body")).toContainText("UNAUTHORISED");

    await expect(
      panel.getByText(publicCreatorIssuer, { exact: true }),
    ).toBeVisible();
    await panel.getByLabel("Provider subject").fill(subject);
    await panel.getByLabel("Local user ID").fill(creator);
    await panel.getByLabel("Author's workspace UUID").fill(workspace);
    await panel.getByRole("button", { name: "Approve public creator" }).click();
    await expect(panel.getByRole("status")).toHaveText(
      "Public creator approved",
    );
    const row = panel.getByRole("row").filter({ hasText: subject });
    await expect(row.getByText("Active", { exact: true })).toBeVisible();
    await page.getByLabel("Creator tool").selectOption("research-consent");
    await expect(page.getByLabel("Tool availability")).toBeVisible();
    await expect(row).toBeVisible();

    await signInPublic();
    await expect(
      publicCreator.getByText("Signed in as a public creator"),
    ).toBeVisible();
    await expect(
      publicCreator.getByRole("heading", {
        name: "Create survey",
        exact: true,
      }),
    ).toBeVisible();
    expect(
      (await publicCreator.request.get("/api/v1/browser-session")).status(),
    ).toBe(200);

    const title = "Synthetic public creator amenities";
    await publicCreator.getByLabel("Survey title").fill(title);
    await publicCreator
      .getByLabel("Question", { exact: true })
      .fill("Was the visit helpful?");
    await publicCreator.getByLabel("Option 1", { exact: true }).fill("Yes");
    await publicCreator.getByLabel("Option 2", { exact: true }).fill("No");
    await publicCreator
      .getByRole("button", { name: "Save draft", exact: true })
      .click();
    const workspaceSurveys = publicCreator.getByRole("region", {
      name: "Workspace surveys",
    });
    await workspaceSurveys
      .getByRole("button", { name: "Open " + title })
      .click();
    const saved = workspaceSurveys.getByRole("region", {
      name: "Saved survey details",
    });
    await saved.getByRole("button", { name: "Edit saved draft" }).click();
    await saved
      .getByLabel("Question type to add")
      .selectOption("multiple_choice");
    await saved
      .getByRole("button", { name: "Add question", exact: true })
      .click();
    await saved
      .getByRole("group", { name: "Question 2", exact: true })
      .getByLabel("Question wording")
      .fill("Which amenities did you use?");
    await saved.getByRole("button", { name: "Save edits" }).click();
    await expect(
      saved.getByRole("button", { name: "Edit saved draft" }),
    ).toBeVisible();
    expect(
      sql(`SELECT draft->'pages'->0->'questions'->1->>'type'
      FROM public.surveys WHERE workspace_id = '${workspace}' AND title = '${title}'`),
    ).toBe("multiple_choice");

    const revoke = row.getByRole("button", { name: "Revoke approval" });
    sql(
      "DELETE FROM public.system_administrators WHERE user_id = '" +
        administrator +
        "'",
    );
    await revoke.focus();
    await expect(revoke).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(panel.getByRole("alert")).toHaveText(
      "System administrator access is required",
    );
    await expect.soft(revoke).toBeFocused({ timeout: 2_000 });
    await expect(row.getByText("Active", { exact: true })).toBeVisible();
    sql(
      "INSERT INTO public.system_administrators (user_id) VALUES ('" +
        administrator +
        "')",
    );

    await revoke.focus();
    await page.keyboard.press("Enter");
    await expect(panel.getByRole("status")).toHaveText(
      "Public creator approval revoked",
    );
    await expect(row.getByText("Revoked", { exact: true })).toBeVisible();
    await expect
      .soft(row.getByText("Revoked", { exact: true }))
      .toBeFocused({ timeout: 2_000 });
    expect(
      sql(`SELECT approved_by || '|' || revoked_by || '|' || workspace_id
           FROM public.public_creator_approvals WHERE subject = '${subject}' AND issuer = '${publicCreatorIssuer}'`),
    ).toBe([administrator, administrator, workspace].join("|"));
    expect(
      (await publicCreator.request.get("/api/v1/browser-session")).status(),
    ).toBe(401);
    await publicCreator.reload();
    await expect(
      publicCreator.getByRole("heading", {
        name: "Create survey",
        exact: true,
      }),
    ).toHaveCount(0);
    await signInPublic();
    await expect(publicCreator.locator("body")).toContainText("UNAUTHORISED");

    await page.reload();
    await expect(row.getByText("Revoked", { exact: true })).toBeVisible();
    await expect(
      row.getByRole("button", { name: "Revoke approval" }),
    ).toHaveCount(0);
  } finally {
    await context.close();
  }
});
