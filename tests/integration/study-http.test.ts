import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { universityResearchAuthor } from "../fixtures/research-consent.ts";
import { surveyFixture } from "../fixtures/survey.ts";

test("a workspace research grant controls the study catalogue and research downloads", async () => {
  const fixture = surveyFixture();
  const headers = { ...universityResearchAuthor(fixture), Connection: "close" };
  const owner = fixture.sql(
    `SELECT user_id FROM public.workspace_memberships WHERE workspace_id='${fixture.workspace}' AND role='owner'`,
  );
  const url =
    fixture.stack.baseUrl() +
    "/api/v1/workspaces/" +
    fixture.workspace +
    "/research-studies";
  const access =
    fixture.stack.baseUrl() +
    "/api/v1/workspaces/" +
    fixture.workspace +
    "/tools/research-studies";
  const get = (path: string) => fetch(path, { headers });
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await get(url)).status, 403);
  assert.deepEqual(await (await get(access)).json(), { allowed: false });
  const before = fixture.sql(
    "SELECT mode FROM public.creator_tool_settings WHERE tool='research-studies'",
  );
  try {
    fixture.sql(`UPDATE public.creator_tool_settings SET mode='approved' WHERE tool='research-studies';
    INSERT INTO public.creator_tool_grants(tool, workspace_id, subject_type, subject_id)
    VALUES ('research-studies','${fixture.workspace}','user','${owner}')`);
    assert.deepEqual(await (await get(access)).json(), { allowed: true });
    const index = await get(url);
    assert.equal(index.status, 200);
    assert.deepEqual(await index.json(), { studies: [] });
    assert.equal(
      (await get(url.replace(fixture.workspace, fixture.outside))).status,
      403,
    );
    const uncreated = url + "/" + randomUUID() + "/export-jobs";
    const queueExport = () => fetch(uncreated, { method: "POST", headers });
    assert.equal((await queueExport()).status, 404);
    const invalid = await fetch(url, { method: "POST", headers, body: "{}" });
    assert.equal(invalid.status, 400);
    fixture.sql(
      `DELETE FROM public.creator_tool_grants WHERE tool='research-studies' AND workspace_id='${fixture.workspace}'`,
    );
    assert.equal((await queueExport()).status, 403);
  } finally {
    fixture.sql(`DELETE FROM public.creator_tool_grants WHERE tool='research-studies' AND workspace_id='${fixture.workspace}';
    UPDATE public.creator_tool_settings SET mode='${before}' WHERE tool='research-studies'`);
  }
});
