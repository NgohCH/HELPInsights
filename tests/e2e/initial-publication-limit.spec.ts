import { expect, test } from "@playwright/test";
import { surveyFixture } from "../fixtures/survey.ts";

test("a signed creator chooses an initial response limit and can explicitly return to unlimited", async ({
  page,
  browser,
  baseURL,
}) => {
  const { sql, workspace } = surveyFixture();
  sql(`INSERT INTO public.institutional_principal_bindings(issuer,subject,user_id)
    SELECT 'http://oidc-simulator:3002','initial-limit-creator',user_id FROM public.workspace_memberships
    WHERE workspace_id='${workspace}' AND role='owner';
    UPDATE public.creator_tool_settings SET mode='university' WHERE tool='response-limit';`);
  try {
    await page.goto("/");
    await page
      .getByRole("link", { name: "Sign in with University account" })
      .click();
    await page
      .getByRole("button", { name: "initial-limit-creator", exact: true })
      .click();
    await page.getByLabel("Survey title").fill("Fictional campus open day");
    await page
      .getByLabel("Question", { exact: true })
      .fill("Which session would you attend?");
    await page.getByLabel("Option 1", { exact: true }).fill("Illustration");
    await page.getByLabel("Option 2", { exact: true }).fill("Design");
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    const publish = page.getByRole("button", {
      name: "Publish survey",
      exact: true,
    });
    const limit = page.getByLabel("Response limit", { exact: true });
    await expect(limit).toBeVisible();
    await limit.fill("10001");
    await expect(limit).toHaveAttribute("aria-invalid", "true");
    await expect(publish).toBeDisabled();
    await limit.fill("1");
    const consent = page.getByLabel("Include synthetic research consent");
    await consent.check();
    await expect(publish).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Remove response limit" }),
    ).toBeVisible();
    await consent.uncheck();
    await expect(limit).toHaveValue("1");
    const publishing = page.waitForResponse((r) =>
      r.url().endsWith("/publish"),
    );
    await publish.click();
    const first = await publishing;
    expect(first.status()).toBe(201);
    expect(first.request().postDataJSON()).toEqual({ responseLimit: 1 });
    const { id, publicToken } = await first.json();
    expect(
      sql(
        `SELECT response_limit||'|'||accepted_count FROM public.publication_response_caps WHERE survey_version_id='${id}'`,
      ),
    ).toBe("1|0");
    for (const status of [201, 409]) {
      const guest = await browser.newContext({ baseURL });
      try {
        const participant = await guest.newPage();
        await participant.goto("/respond/" + publicToken);
        await participant
          .getByRole("radio", { name: "Illustration", exact: true })
          .check();
        const submit = participant.waitForResponse((r) =>
          r.url().endsWith("/responses"),
        );
        await participant
          .getByRole("button", { name: "Submit response" })
          .click();
        expect((await submit).status()).toBe(status);
      } finally {
        await guest.close();
      }
    }
    expect(
      sql(
        `SELECT accepted_count FROM public.publication_response_caps WHERE survey_version_id='${id}'`,
      ),
    ).toBe("1");
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    await expect(limit).toHaveValue("");
    await limit.fill("2");
    sql(
      "UPDATE public.creator_tool_settings SET mode='off' WHERE tool='response-limit'",
    );
    await page.route("**/tools/response-limit", (route) =>
      route.abort("failed"),
    );
    const denied = page.waitForResponse((r) => r.url().endsWith("/publish"));
    await publish.click();
    const stale = await denied;
    expect(stale.status()).toBe(403);
    expect(stale.request().postDataJSON()).toEqual({ responseLimit: 2 });
    await expect(publish).toBeDisabled();
    await page.getByRole("button", { name: "Remove response limit" }).click();
    const unlimited = page.waitForResponse((r) => r.url().endsWith("/publish"));
    await publish.click();
    const second = await unlimited;
    expect(second.status()).toBe(201);
    expect(second.request().postData()).toBeNull();
    const later = await second.json();
    expect(
      sql(
        `SELECT count(*) FROM public.publication_response_caps WHERE survey_version_id='${later.id}'`,
      ),
    ).toBe("0");
  } finally {
    sql(
      "UPDATE public.creator_tool_settings SET mode='all' WHERE tool='response-limit'",
    );
  }
});
