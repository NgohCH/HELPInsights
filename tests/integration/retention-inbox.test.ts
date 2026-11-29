import assert from "node:assert/strict";
import test from "node:test";
import { definition } from "../fixtures/survey.ts";
import { retentionInboxFixture } from "../fixtures/retention-inbox.ts";

test("the owner pages all due notices in expiry and ID order, independently of the catalogue", async () => {
  const { stack, sql, workspace, outside, ownerToken, outsiderToken, surveys } =
    retentionInboxFixture();
  const base = stack.baseUrl() + "/api/v1";
  const get = (path: string, token: string) =>
    fetch(base + path, {
      headers: { Authorization: "Bearer " + token, Connection: "close" },
    });
  const catalogue = await get("/surveys?workspaceId=" + workspace, ownerToken);
  assert.equal(catalogue.status, 200);
  const cataloguePage = await catalogue.json();
  assert.equal(cataloguePage.items.length, 25);
  assert.ok(
    cataloguePage.items.every(
      (item: { status: string }) => item.status === "draft",
    ),
  );
  sql(`UPDATE public.surveys SET expiry_at=now()+interval '2 days' WHERE id='${surveys[2]}';
    UPDATE public.owner_retention_notices n SET expiry_at=s.expiry_at
    FROM public.surveys s WHERE s.id=n.survey_id AND s.id='${surveys[2]}'`);
  const path = "/workspaces/" + workspace + "/retention-notices";
  const first = await get(path, ownerToken);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-store");
  const page = await first.json();
  assert.deepEqual(
    page.items.map((item: { id: string }) => item.id),
    [surveys[2], surveys[0], surveys[1], ...surveys.slice(3, 10)],
  );
  assert.ok(page.items[1].protectedUntil);
  assert.equal(page.items[0].protectedUntil, null);
  assert.deepEqual(Object.keys(page.items[0]).sort(), [
    "expiryAt",
    "id",
    "protectedUntil",
    "title",
  ]);
  assert.equal(page.nextCursor, surveys[9]);
  const next = await get(path + "?cursor=" + page.nextCursor, ownerToken);
  assert.equal(next.status, 200);
  const rest = await next.json();
  assert.deepEqual(
    rest.items.map((item: { id: string }) => item.id),
    surveys.slice(10, 12),
  );
  assert.equal(rest.nextCursor, null);
  assert.equal((await get(path, outsiderToken)).status, 403);
  sql(`INSERT INTO public.workspace_memberships(workspace_id,user_id,role)
      SELECT '${workspace}', m.user_id,'editor' FROM public.workspace_memberships m
      WHERE m.workspace_id='${outside}' AND NOT EXISTS (SELECT FROM public.workspace_memberships old WHERE old.workspace_id='${workspace}' AND old.user_id=m.user_id)`);
  assert.equal((await get(path, outsiderToken)).status, 403);
  assert.equal((await get(path + "?cursor=invalid", ownerToken)).status, 400);
  sql(`WITH policy AS (INSERT INTO public.retention_policies(workspace_id,days_after_close,notice_days)
      VALUES ('${outside}',7,7) RETURNING id),
    survey AS (INSERT INTO public.surveys(workspace_id,retention_policy_id,title,privacy_mode,status)
      SELECT '${outside}',id,'Other workspace notice','anonymous','published' FROM policy RETURNING id),
    version AS (INSERT INTO public.survey_versions(survey_id,version,definition,hash)
      SELECT id,1,$fixture$${JSON.stringify(definition)}$fixture$,repeat('a',64) FROM survey RETURNING id)
    INSERT INTO public.distributions(survey_version_id,token_hash)
      SELECT id,decode(replace(id::text,'-','') || replace(id::text,'-',''),'hex') FROM version;
    UPDATE public.surveys SET status='closed' WHERE workspace_id='${outside}' AND title='Other workspace notice'`);
  const otherPage = await get(
    "/workspaces/" + outside + "/retention-notices",
    ownerToken,
  );
  assert.equal(otherPage.status, 200);
  assert.deepEqual(
    (await otherPage.json()).items.map((item: { title: string }) => item.title),
    ["Other workspace notice"],
  );
  const elsewhere = await get(
    "/workspaces/" + outside + "/retention-notices?cursor=" + page.nextCursor,
    ownerToken,
  );
  assert.equal(elsewhere.status, 200);
  assert.deepEqual(await elsewhere.json(), { items: [], nextCursor: null });
});
