import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  researchFixture,
  universityResearchAuthor,
} from "../fixtures/research-consent.ts";

test("a participant opens their study link on two occasions and records one observation per wave", async ({
  browser,
}) => {
  const f = researchFixture({ Connection: "close" });
  const base = f.stack.baseUrl();
  const author = { ...universityResearchAuthor(f), Connection: "close" };
  const owner = f.sql(
    `SELECT user_id FROM public.workspace_memberships WHERE workspace_id='${f.workspace}' AND role='owner'`,
  );
  const oldMode = f.sql(
    "SELECT mode FROM public.creator_tool_settings WHERE tool='research-studies'",
  );
  const api = base + "/api/v1/workspaces/" + f.workspace + "/research-studies";
  const code = randomBytes(32).toString("base64url");
  const post = (url: string, data: object) =>
    fetch(url, { method: "POST", headers: author, body: JSON.stringify(data) });
  try {
    f.sql(`UPDATE public.creator_tool_settings SET mode='approved' WHERE tool='research-studies';
    INSERT INTO public.creator_tool_grants(tool,workspace_id,subject_type,subject_id) VALUES ('research-studies','${f.workspace}','user','${owner}')`);
    const instrument = (type: "rating" | "number") =>
      f.prepare({
        schemaVersion: "1",
        title: "Synthetic practice",
        pages: [
          {
            id: "practice",
            questions: [
              {
                id: "hours",
                code: "hours",
                title: "Practice hours",
                type,
                required: false,
              },
              {
                id: "rest",
                code: "rest",
                title: "Rest breaks",
                type: "number",
                required: false,
              },
            ],
          },
        ],
      });
    const baseline = await f.publish(
      (await instrument("rating")).request,
      false,
    );
    const followup = await f.publish(
      (await instrument("number")).request,
      false,
    );
    const study = await post(api, {
      title: "Synthetic repeat practice",
      clearanceReference: "DEMO-42",
      retentionDays: 30,
      retentionPolicyId: f.sql(
        `SELECT id FROM public.retention_policies WHERE workspace_id='${f.workspace}'`,
      ),
      assignmentSeed: "synthetic-practice",
      arms: ["group_a", "group_b"],
      items: [
        {
          code: "hours",
          label: "Practice hours",
          min: 1.2,
          max: 4.8,
          measure: "scale",
        },
        { code: "rest", label: "Rest breaks", min: 0, max: 8 },
      ],
      scales: [],
      waves: [
        { wave: 1, label: "First observation", surveyVersionId: baseline.id },
        { wave: 2, label: "Second observation", surveyVersionId: followup.id },
      ],
    });
    expect(study.status).toBe(201);
    const id = (await study.json()).id;
    const link = await post(api + "/" + id + "/participant-links", {
      participantCode: code,
    });
    expect(link.status).toBe(201);
    const path = (await link.json()).path;
    expect(/^\/study\/participate#[A-Za-z0-9_-]{43}$/.test(path)).toBe(true);
    for (const [wave, value] of [
      ["First observation", "2"],
      ["Second observation", "2.5"],
    ]) {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        await page.goto(base + path);
        await expect(
          page.getByRole("heading", { name: "Synthetic repeat practice" }),
        ).toBeVisible();
        expect(new URL(page.url()).hash).toBe("");
        await page.getByLabel("Study wave").selectOption({ label: wave });
        const input = page.getByLabel("Practice hours", { exact: true });
        if (wave === "First observation") {
          await expect(input).toHaveAttribute("step", "1");
          await expect(input).toHaveAttribute("min", "2");
          await expect(input).toHaveAttribute("max", "4");
          await input.fill("2.5");
          await page
            .getByRole("button", { name: "Submit observation" })
            .click();
          await expect(input).toBeFocused();
          expect(
            f.sql(
              `SELECT count(*) FROM public.research_study_records WHERE study_id='${id}'`,
            ),
          ).toBe("0");
        } else await expect(input).toHaveAttribute("step", "any");
        await input.fill(value);
        await page.getByLabel("Rest breaks", { exact: true }).fill("0");
        if (
          wave === "Second observation" &&
          process.env.HELPINSIGHTS_CAPTURE_RESEARCH_EXPORT === "1"
        )
          await page
            .locator("main")
            .screenshot({ path: "runtime-evidence/research-participant.png" });
        await page.getByRole("button", { name: "Submit observation" }).click();
        await expect(page.getByRole("status")).toHaveText(
          "Observation recorded.",
        );
      } finally {
        await context.close();
      }
    }
    expect(
      f.sql(
        `SELECT count(*)||'|'||count(DISTINCT participant_key) FROM public.research_study_records WHERE study_id='${id}'`,
      ),
    ).toBe("2|1");
    expect(
      f.sql(
        `SELECT string_agg(answers->>'hours',',' ORDER BY wave) FROM public.research_study_records WHERE study_id='${id}'`,
      ),
    ).toBe("2,2.5");
    expect(
      f.sql(
        `SELECT count(*) FROM public.research_study_records WHERE study_id='${id}' AND answers->>'rest'='0'`,
      ),
    ).toBe("2");
    expect(
      (await post(api + "/" + id + "/withdrawals", { participantCode: code }))
        .status,
    ).toBe(200);
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto(base + path);
      await expect(page.getByRole("alert")).toHaveText(
        "This study link is unavailable.",
      );
      await expect(page.getByLabel("Practice hours")).toHaveCount(0);
    } finally {
      await context.close();
    }
  } finally {
    f.sql(`DELETE FROM public.creator_tool_grants WHERE tool='research-studies' AND workspace_id='${f.workspace}';
    UPDATE public.creator_tool_settings SET mode='${oldMode}' WHERE tool='research-studies'`);
  }
});
