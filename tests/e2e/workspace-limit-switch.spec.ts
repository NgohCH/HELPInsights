import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { definition, surveyFixture } from "../fixtures/survey.ts";

declare global {
  interface Window {
    heldLimitDecision?: { allowed: boolean; release(): void };
  }
}

// Delay delivery after Chromium receives and parses the real API response. This
// exercises completion after a component has unmounted even if fetch was aborted.
async function holdNextDecision(page: Page, workspace: string) {
  await page.evaluate(
    (path) => {
      window.heldLimitDecision = undefined;
      const parse = Response.prototype.json;
      Response.prototype.json = async function () {
        const data = await parse.call(this);
        if (new URL(this.url).pathname !== path) return data;
        Response.prototype.json = parse;
        await new Promise<void>((release) => {
          window.heldLimitDecision = { allowed: data.allowed, release };
        });
        return data;
      };
    },
    "/api/v1/workspaces/" + workspace + "/tools/response-limit",
  );
}

async function releaseDecision(page: Page) {
  await page.evaluate(async () => {
    if (!window.heldLimitDecision)
      throw Error("No permission decision is waiting");
    window.heldLimitDecision.release();
    window.heldLimitDecision = undefined;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

test("late workspace permission results cannot enable or discard another survey's response limit", async ({
  page,
}) => {
  const { sql, workspace, outside, retentionPolicy, ownerToken } =
    surveyFixture();
  const outsidePolicy = randomUUID();
  const owner = sql(
    `SELECT user_id FROM public.workspace_memberships WHERE workspace_id='${workspace}' AND role='owner'`,
  );
  const peer = sql(
    `SELECT user_id FROM public.workspace_memberships WHERE workspace_id='${outside}' AND role='owner'`,
  );
  sql(`INSERT INTO public.workspace_memberships(workspace_id,user_id,role) VALUES ('${outside}','${owner}','editor');
    INSERT INTO public.retention_policies(id,workspace_id,days_after_close) VALUES ('${outsidePolicy}','${outside}',60);
    INSERT INTO public.institutional_principal_bindings(issuer,subject,user_id)
    VALUES ('http://oidc-simulator:3002','workspace-limit-creator','${owner}');
    INSERT INTO public.creator_tool_grants(tool,workspace_id,subject_type,subject_id) VALUES
      ('response-limit','${workspace}','user','${owner}'),('response-limit','${outside}','user','${peer}');
    UPDATE public.creator_tool_settings SET mode='approved' WHERE tool='response-limit';`);
  const grants = () =>
    sql(`SELECT workspace_id||'|'||subject_id FROM public.creator_tool_grants
    WHERE tool='response-limit' AND workspace_id IN ('${workspace}','${outside}') ORDER BY workspace_id,subject_id`);
  const originalGrants = grants();
  const headers = { Authorization: "Bearer " + ownerToken };
  async function prepare(
    workspaceId: string,
    retentionPolicyId: string,
    title: string,
  ) {
    const created = await page.request.post("/api/v1/surveys", {
      headers,
      data: { workspaceId, retentionPolicyId, title, privacyMode: "anonymous" },
    });
    expect(created.status()).toBe(201);
    const { id } = await created.json();
    const saved = await page.request.put("/api/v1/surveys/" + id + "/draft", {
      headers: { ...headers, "If-Match": created.headers().etag },
      data: { ...definition, title },
    });
    expect(saved.status()).toBe(200);
    return { id, title, workspaceId };
  }
  try {
    const allowed = await prepare(workspace, retentionPolicy, "Arts open day");
    const denied = await prepare(
      outside,
      outsidePolicy,
      "Engineering open day",
    );
    await page.goto("/");
    await page
      .getByRole("link", { name: "Sign in with University account" })
      .click();
    await page
      .getByRole("button", { name: "workspace-limit-creator", exact: true })
      .click();
    const details = page.getByRole("region", { name: "Saved survey details" });
    const field = details.getByLabel("Response limit", { exact: true });
    async function selectSurvey(survey: typeof allowed) {
      await page
        .getByRole("combobox", { name: "Workspace", exact: true })
        .selectOption(survey.workspaceId);
      await page
        .getByRole("button", { name: "Open " + survey.title, exact: true })
        .click();
    }
    async function openForm(survey: typeof allowed) {
      const check = page.waitForResponse((r) =>
        r
          .url()
          .endsWith(
            "/workspaces/" + survey.workspaceId + "/tools/response-limit",
          ),
      );
      await details
        .getByRole("button", { name: "Publish saved draft" })
        .click();
      const response = await check;
      expect(response.status()).toBe(200);
      await details
        .getByRole("combobox", { name: "Audience" })
        .selectOption("open");
      return (await response.json()).allowed;
    }
    async function publish(survey: typeof allowed, responseLimit?: number) {
      const sending = page.waitForResponse((r) =>
        r.url().endsWith("/surveys/" + survey.id + "/publish"),
      );
      await details.getByRole("button", { name: "Publish version" }).click();
      const response = await sending;
      expect(response.status()).toBe(201);
      expect(response.request().postDataJSON()).toEqual(
        responseLimit === undefined
          ? { eligibilityMode: "open" }
          : { eligibilityMode: "open", responseLimit },
      );
      const { id } = await response.json();
      expect(
        sql(`SELECT coalesce(c.response_limit::text,'unlimited') FROM public.survey_versions v
        JOIN public.distributions d ON d.survey_version_id=v.id LEFT JOIN public.publication_response_caps c ON c.survey_version_id=v.id
        WHERE v.id='${id}' AND v.survey_id='${survey.id}'`),
      ).toBe(responseLimit?.toString() ?? "unlimited");
    }
    await selectSurvey(allowed);
    await holdNextDecision(page, workspace);
    expect(await openForm(allowed)).toBe(true);
    await expect
      .poll(() => page.evaluate(() => window.heldLimitDecision?.allowed))
      .toBe(true);
    await selectSurvey(denied);
    expect(await openForm(denied)).toBe(false);
    await releaseDecision(page);
    await expect(field).toHaveCount(0);
    await publish(denied);

    await holdNextDecision(page, outside);
    expect(await openForm(denied)).toBe(false);
    await expect
      .poll(() => page.evaluate(() => window.heldLimitDecision?.allowed))
      .toBe(false);
    await selectSurvey(allowed);
    expect(await openForm(allowed)).toBe(true);
    await field.fill("2");
    await releaseDecision(page);
    await expect(field).toBeEnabled();
    await expect(field).toHaveValue("2");
    await publish(allowed, 2);
    expect(grants()).toBe(originalGrants);
  } finally {
    sql(`DELETE FROM public.creator_tool_grants WHERE tool='response-limit' AND workspace_id IN ('${workspace}','${outside}');
      UPDATE public.creator_tool_settings SET mode='all' WHERE tool='response-limit'`);
  }
});
