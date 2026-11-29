import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { liveQuizFixture } from "../fixtures/live-quiz.ts";

test("an opted-in closure schedules a single owner notice and rechecks current holds and membership", async () => {
  const {
    api,
    owner,
    outsider,
    sql,
    stack,
    retentionPolicy,
    workspace,
    outside,
    quizVersionId,
  } = await liveQuizFixture(undefined, { Connection: "close" });
  const survey = sql(
    `SELECT survey_id FROM public.survey_versions WHERE id='${quizVersionId}'`,
  );
  assert.match(survey, /^[a-f0-9-]{36}$/);
  sql(
    `UPDATE public.retention_policies SET notice_days=1 WHERE id='${retentionPolicy}'`,
  );
  const closed = await api(
    "/surveys/" + survey + "/close",
    "POST",
    undefined,
    owner,
  );
  assert.equal(closed.status, 200);
  assert.equal(
    (await api("/surveys/" + survey + "/close", "POST", undefined, owner))
      .status,
    409,
  );
  const list = async (authorization: string) => {
    const r = await api(
      "/surveys?workspaceId=" + workspace,
      "GET",
      undefined,
      authorization,
    );
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("cache-control"), "no-store");
    return (await r.json()).items.find((s: { id: string }) => s.id === survey);
  };
  assert.equal((await list(owner)).retentionNotice, undefined);
  assert.equal(
    sql(`SELECT count(*),min(extract(epoch FROM expiry_at - due_at)/3600)::int
    FROM public.owner_retention_notices WHERE survey_id='${survey}'`),
    "1|24",
  );
  sql(
    `UPDATE public.owner_retention_notices SET due_at=statement_timestamp()-interval '1 minute' WHERE survey_id='${survey}'`,
  );
  const notice = (await list(owner)).retentionNotice;
  assert.deepEqual(Object.keys(notice).sort(), ["expiryAt", "protectedUntil"]);
  assert.equal(
    Date.parse(notice.expiryAt),
    Date.parse((await closed.json()).expiryAt),
  );
  assert.equal(notice.protectedUntil, null);
  const denied = await api(
    "/surveys?workspaceId=" + workspace,
    "GET",
    undefined,
    outsider,
  );
  assert.equal(denied.status, 403);
  sql(`INSERT INTO public.workspace_memberships(workspace_id,user_id,role)
    SELECT '${workspace}',user_id,'editor' FROM public.workspace_memberships WHERE workspace_id='${outside}'
    ON CONFLICT DO NOTHING`);
  assert.equal((await list(outsider)).retentionNotice, undefined);
  sql(`INSERT INTO public.retention_holds (survey_id,approved_by,reason,evidence_reference,applied_at,expires_at)
    SELECT '${survey}',user_id,'legal','${randomUUID()}',now(),now()+interval '2 days' FROM public.workspace_memberships WHERE workspace_id='${workspace}' AND role='owner'`);
  const held = (await list(owner)).retentionNotice;
  assert.ok(Date.parse(held.protectedUntil) > Date.now());
  sql(
    `UPDATE public.retention_policies SET notice_days=NULL WHERE id='${retentionPolicy}'`,
  );
  assert.deepEqual(
    await Promise.all([list(owner), list(owner)]).then((items) =>
      items.map((item) => item.retentionNotice),
    ),
    [held, held],
  );
  stack.compose("restart", "postgres");
  stack.compose(
    "up",
    "-d",
    "--wait",
    "--wait-timeout",
    "90",
    "postgres",
    "app",
  );
  assert.deepEqual((await list(owner)).retentionNotice, held);
  assert.equal(
    sql(
      `SELECT count(*) FROM public.owner_retention_notices WHERE survey_id='${survey}'`,
    ),
    "1",
  );
  sql(`UPDATE public.surveys SET expiry_at=now()-interval '1 day' WHERE id='${survey}';
    UPDATE public.owner_retention_notices n SET due_at=s.expiry_at-interval '1 day',expiry_at=s.expiry_at
      FROM public.surveys s WHERE s.id=n.survey_id AND s.id='${survey}'`);
  assert.equal((await list(owner)).retentionNotice, undefined);
  assert.equal(
    sql(
      `SELECT disposition FROM public.retention_disposition('${survey}',statement_timestamp())`,
    ),
    "held",
  );
  assert.equal(
    sql(
      "SELECT has_table_privilege('helpinsights_app','public.owner_retention_notices','SELECT')",
    ),
    "f",
  );
});
