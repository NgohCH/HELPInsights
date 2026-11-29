import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import {
  researchFixture,
  universityResearchAuthor,
} from "../fixtures/research-consent.ts";

async function prepareStudyWorkspace() {
  const fixture = researchFixture();
  const { workspace, sql } = fixture;
  const draft = await fixture.prepare({
    title: "Synthetic workshop instrument",
    schemaVersion: "1",
    pages: [
      {
        id: "measures",
        questions: [
          {
            id: "rating",
            code: "rating",
            type: "rating",
            title: "Workshop rating",
            required: false,
          },
          {
            id: "clarity",
            code: "clarity",
            type: "number",
            title: "Workshop clarity",
            required: false,
          },
        ],
      },
    ],
  });
  const version = await fixture.publish(draft.request, false);
  const author = sql(
    `SELECT user_id FROM public.workspace_memberships WHERE workspace_id = '${workspace}' AND role = 'owner'`,
  );
  const administrator = { ...fixture, workspace: fixture.outside };
  sql(
    `UPDATE public.retention_policies SET notice_days=14 WHERE id='${fixture.retentionPolicy}'`,
  );
  const adminHeaders = universityResearchAuthor(administrator);
  sql(
    `INSERT INTO public.system_administrators SELECT user_id FROM public.workspace_memberships WHERE workspace_id = '${administrator.workspace}' AND role = 'owner'`,
  );
  return { workspace, sql, draft, version, author, adminHeaders };
}

let prepared: Awaited<ReturnType<typeof prepareStudyWorkspace>>;
test.beforeAll(async () => {
  prepared = await prepareStudyWorkspace();
});
test("University researcher pins two waves, records and exports repeat measures, then withdraws a participant", async ({
  page,
}) => {
  const { workspace, sql, draft, version, author, adminHeaders } = prepared;
  const code = randomBytes(32).toString("base64url");
  const settings = "/api/v1/admin/tools/research-studies";
  const grant = {
    workspaceId: workspace,
    subjectType: "user",
    subjectId: author,
  };
  const change = (data: object) =>
    page.request.post(settings, { headers: adminHeaders, data });
  let enabled = false;
  sql(`INSERT INTO public.institutional_principal_bindings (issuer,subject,user_id)
       SELECT 'http://oidc-simulator:3002','research-study-author',user_id
       FROM public.workspace_memberships WHERE workspace_id = '${workspace}' AND role = 'owner'`);
  try {
    await page.goto("/");
    await page
      .getByRole("link", { name: "Sign in with University account" })
      .click();
    await page
      .getByRole("button", { name: "research-study-author", exact: true })
      .click();
    await expect(page.getByLabel("Survey title")).toBeVisible();
    const defaults = await page.request.get(settings, {
      headers: adminHeaders,
    });
    expect(defaults.status()).toBe(200);
    expect((await defaults.json()).mode).toBe("off");
    await expect(
      page.getByRole("link", { name: "Research studies", exact: true }),
    ).toHaveCount(0);
    expect((await change({ action: "mode", mode: "approved" })).status()).toBe(
      200,
    );
    enabled = true;
    expect((await change({ action: "grant", ...grant })).status()).toBe(200);
    await page.reload();
    await page
      .getByRole("link", { name: "Research studies", exact: true })
      .click();
    const panel = page.getByRole("region", {
      name: "Research studies",
      exact: true,
    });
    await expect(panel.getByText(/pseudonymous/i).first()).toBeVisible();
    await panel.getByRole("button", { name: "New study" }).click();
    await panel.getByLabel("Study title").fill("Synthetic workshop follow-up");
    await panel.getByLabel("External clearance reference").fill("SYN-BOARD-14");
    await expect(
      panel.getByLabel("External consent version reference"),
    ).toBeVisible();
    await panel
      .getByLabel("External consent version reference")
      .fill("SYN-CONSENT-v3");
    await panel.getByLabel("Instrument rights reference").fill("SYN-RIGHTS-02");
    await panel
      .getByLabel("Assignment seed")
      .fill("synthetic-reproducible-arm-seed-001");
    await panel.getByLabel("Assignment arms").fill("comparison, workshop");
    await panel.getByLabel("Wave label").fill("Baseline");
    await panel.getByLabel("Source survey").selectOption(draft.id);
    await panel.getByLabel("Published version").selectOption(version.id);
    await panel.getByRole("button", { name: "Add wave" }).click();
    const followup = panel.getByRole("group", { name: "Wave 2", exact: true });
    await followup.getByLabel("Wave label").fill("Follow-up");
    await followup.getByLabel("Source survey").selectOption(draft.id);
    await followup.getByLabel("Published version").selectOption(version.id);
    await expect(panel.getByLabel("Instrument question")).toBeVisible();
    await panel.getByLabel("Instrument question").selectOption("rating");
    await panel.getByLabel("Item label").fill("Workshop rating");
    await expect(panel.getByLabel("Measurement level")).toHaveValue("ordinal");

    await panel.getByLabel("Minimum value").fill("1");
    await panel.getByLabel("Maximum value").fill("5");
    await panel.getByRole("button", { name: "Add item" }).click();
    const second = panel.getByRole("group", { name: "Item 2", exact: true });
    await second.getByLabel("Instrument question").selectOption("clarity");
    await second.getByLabel("Item label").fill("Workshop clarity");
    await expect(second.getByLabel("Measurement level")).toHaveValue("scale");
    await second
      .getByLabel("Value labels (optional)")
      .fill("1=Low endpoint\n5=High endpoint");
    await second.getByLabel("Measurement level").selectOption("nominal");
    await second.getByLabel("Measurement level").selectOption("scale");

    await panel.getByRole("button", { name: "Add scale" }).click();
    await panel.getByLabel("Scale code").fill("adjusted");
    await panel.getByLabel("Scale label").fill("Adjusted rating");
    await panel.getByLabel("Reverse score Workshop rating").check();
    const retention = panel.getByLabel("Study retention days", { exact: true });
    await expect(retention).toBeVisible();
    await expect(retention).toHaveValue("");
    await panel.getByRole("button", { name: "Create study" }).click();
    await expect(retention).toBeFocused();
    expect(
      sql(
        `SELECT count(*) FROM public.research_studies WHERE workspace_id = '${workspace}'`,
      ),
    ).toBe("0");
    await retention.fill("0");
    await panel.getByRole("button", { name: "Create study" }).click();
    await expect(retention).toBeFocused();
    await retention.fill("14");
    await panel.getByRole("button", { name: "Create study" }).click();
    await expect(
      panel.getByRole("heading", { name: "Synthetic workshop follow-up" }),
    ).toBeVisible();
    await page.reload();
    await expect(
      panel.getByText(/Download an authorised copy before the study expires/),
    ).toBeVisible();
    await panel
      .getByRole("button", { name: "Open Synthetic workshop follow-up" })
      .click();
    await expect(
      panel.getByText("SYN-CONSENT-v3", { exact: true }),
    ).toBeVisible();
    await expect(
      panel.getByText("SYN-RIGHTS-02", { exact: true }),
    ).toBeVisible();
    await expect(panel.getByText("14 days", { exact: true })).toBeVisible();
    const study = sql(
      `SELECT id FROM public.research_studies WHERE workspace_id = '${workspace}'`,
    );
    expect(
      sql(
        `SELECT config->>'retentionDays' FROM public.research_studies WHERE id = '${study}'`,
      ),
    ).toBe("14");
    expect(
      sql(
        `SELECT (config#>>'{items,0,measure}') || '|' || (config#>>'{items,1,measure}') FROM public.research_studies WHERE id='${study}'`,
      ),
    ).toBe("ordinal|scale");
    const pinnedHash = sql(
      `SELECT hash FROM public.survey_versions WHERE id = '${version.id}'`,
    );
    expect(pinnedHash).toMatch(/^[a-f0-9]{64}$/);
    expect(
      sql(
        `SELECT count(*) FROM public.research_study_waves WHERE study_id = '${study}' AND survey_version_id = '${version.id}'`,
      ),
    ).toBe("2");
    const assign = panel.getByRole("form", { name: "Assign participant" });
    await assign.getByLabel("External participant code").fill(code);
    await assign.getByRole("button", { name: "Assign participant" }).click();
    await expect(panel.getByRole("status")).toHaveText(
      /^Assigned arm: (comparison|workshop)$/,
    );
    const arm = (await panel.getByRole("status").innerText()).split(": ")[1];
    const links = panel.getByRole("form", { name: "Participant link" });
    await links.getByLabel("External participant code").fill(code);
    await links.getByRole("button", { name: "Issue participant link" }).click();
    await expect(links.getByLabel("Private participant link")).toHaveValue(
      /\/study\/participate#[A-Za-z0-9_-]{32,}$/,
    );
    await expect(
      links.getByRole("link", { name: "Open participant form" }),
    ).toHaveAttribute("referrerpolicy", "no-referrer");
    await links.getByRole("button", { name: "Hide link" }).click();
    await expect(links.getByLabel("Private participant link")).toHaveCount(0);
    const record = panel.getByRole("form", { name: "Record a wave" });
    for (const [wave, answer] of [
      ["1", "4"],
      ["2", "2"],
    ]) {
      await record.getByLabel("External participant code").fill(code);
      await record.getByLabel("Study wave").selectOption(wave);
      await expect(record.getByLabel("Workshop rating")).toHaveAttribute(
        "step",
        "1",
      );
      // Endpoint labels do not turn a Number question into an integer input.
      await expect(record.getByLabel("Workshop clarity")).toHaveAttribute(
        "step",
        "any",
      );
      await record.getByLabel("Workshop rating").fill(answer);
      await record.getByLabel("Workshop clarity").fill("3");
      await record.getByRole("button", { name: "Save wave record" }).click();
      await expect(panel.getByRole("status")).toHaveText(
        "Wave " + wave + " saved. Assigned arm: " + arm,
      );
      await expect(record.getByLabel("External participant code")).toHaveValue(
        "",
      );
    }
    async function exportData(capture = false) {
      const queued = page.waitForResponse(
        (reply) =>
          reply.request().method() === "POST" &&
          reply.url().endsWith("/export-jobs"),
      );
      const delivered = page.waitForResponse(
        (reply) =>
          reply.url().includes("/export-jobs/") &&
          reply.url().includes("/download/"),
      );
      const downloading = page.waitForEvent("download");
      await panel
        .getByRole("button", { name: "Download study export" })
        .click();
      const file = await downloading;
      expect((await queued).status()).toBe(202);
      expect((await delivered).status()).toBe(200);
      if (capture && process.env.HELPINSIGHTS_CAPTURE_RESEARCH_EXPORT === "1") {
        await file.saveAs("runtime-evidence/final-study.zip");
        await panel.screenshot({
          path: "runtime-evidence/research-workspace.png",
        });
      }
      const archive = unzipSync(await readFile((await file.path())!));
      expect(Object.keys(archive)).toEqual(
        expect.arrayContaining([
          "research.csv",
          "research.sav",
          "codebook.json",
          "manifest.json",
          "import.R",
        ]),
      );
      const csv = strFromU8(archive["research.csv"]);
      const manifest = JSON.parse(strFromU8(archive["manifest.json"]));
      expect(manifest.waves).toEqual([
        {
          wave: 1,
          label: "Baseline",
          surveyVersionId: version.id,
          publishedSha256: pinnedHash,
        },
        {
          wave: 2,
          label: "Follow-up",
          surveyVersionId: version.id,
          publishedSha256: pinnedHash,
        },
      ]);
      for (const payload of Object.values(archive)) {
        expect(
          Buffer.from(payload).includes(Buffer.from("SYN-CONSENT-v3")),
        ).toBe(false);
        expect(
          Buffer.from(payload).includes(Buffer.from("SYN-RIGHTS-02")),
        ).toBe(false);
      }
      expect(csv).not.toContain(code);
      return csv.trim().split(/\r?\n/);
    }
    // Hold the status request at the browser boundary so cancellation is deterministic
    // even when the real worker completes the disposable job immediately.
    const statusPattern = "**/export-jobs/*";
    let releaseStatus!: () => void;
    const heldStatus = new Promise<void>((resolve) => {
      releaseStatus = resolve;
    });
    const observedStatus = page.waitForRequest(
      (request) =>
        request.method() === "GET" &&
        /\/export-jobs\/[a-f0-9-]+$/.test(request.url()),
    );
    let cancelledDownloads = 0;
    const countDownload = () => {
      cancelledDownloads++;
    };
    page.on("download", countDownload);
    await page.route(statusPattern, async (route) => {
      await heldStatus;
      await route.continue().catch((error) => {
        if (!route.request().failure()) throw error;
      });
    });
    try {
      await panel
        .getByRole("button", { name: "Download study export" })
        .click();
      await observedStatus;
      await panel.getByRole("button", { name: "Cancel export wait" }).click();
      await expect(panel.getByRole("status")).toHaveText(
        "Stopped waiting for the study export.",
      );
      await expect(
        panel.getByRole("button", { name: "Download study export" }),
      ).toBeEnabled();
    } finally {
      releaseStatus();
      await page.unroute(statusPattern);
      page.off("download", countDownload);
    }
    expect(cancelledDownloads).toBe(0);
    const rows = await exportData(true);
    expect(
      sql(
        `SELECT count(*) || ':' || count(DISTINCT participant_key) FROM public.research_study_records WHERE study_id = '${study}'`,
      ),
    ).toBe("2:1");
    expect(rows).toHaveLength(3);
    const columns = rows[0].split(",");
    const exported = rows
      .slice(1)
      .map((row) =>
        Object.fromEntries(
          row.split(",").map((value, index) => [columns[index], value]),
        ),
      );
    expect(
      exported.map((r) => [r.wave, r.rating, r.clarity, r.adjusted]),
    ).toEqual([
      ["1", "4", "3", "2.5"],
      ["2", "2", "3", "3.5"],
    ]);
    expect(exported[0].participant_key).toBe(exported[1].participant_key);
    for (const row of exported) {
      expect(row.survey_version_id).toBe(version.id);
      expect(row.arm).toBe(arm === "comparison" ? "1" : "2");
    }
    const withdrawal = panel.getByRole("form", {
      name: "Withdraw participant",
    });
    await expect(
      withdrawal.getByText(/approved hold can postpone erasure/i),
    ).toBeVisible();
    await withdrawal.getByLabel("External participant code").fill(code);
    await withdrawal.getByLabel("Confirm withdrawal of all waves").check();
    await withdrawal
      .getByRole("button", { name: "Withdraw participant" })
      .click();
    await expect(panel.getByRole("status")).toContainText(
      "Participant withdrawn",
    );
    expect(await exportData()).toHaveLength(1);
    expect(
      sql(
        `SELECT count(*) FROM public.research_study_records WHERE study_id = '${study}'`,
      ),
    ).toBe("0");
    expect(
      sql(
        `SELECT count(*) FROM public.research_study_participants WHERE study_id = '${study}'`,
      ),
    ).toBe("0");
    expect(
      sql(
        `SELECT count(*) FROM public.responses WHERE survey_version_id = '${version.id}'`,
      ),
    ).toBe("0");
  } finally {
    sql(
      `DELETE FROM public.creator_tool_grants WHERE tool = 'research-studies' AND workspace_id = '${workspace}' AND subject_id = '${author}';
       ${enabled ? "UPDATE public.creator_tool_settings SET mode = 'off' WHERE tool = 'research-studies';" : ""}
       DELETE FROM public.institutional_principal_bindings WHERE issuer = 'http://oidc-simulator:3002' AND subject = 'research-study-author' AND user_id = '${author}'`,
    );
  }
});
