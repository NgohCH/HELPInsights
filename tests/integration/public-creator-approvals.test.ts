import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { surveyFixture } from "../fixtures/survey.ts";
import {
  publicCreatorIssuer,
  signedBrowserProof,
  universityIssuer,
} from "../fixtures/signed-browser-proof.ts";

test("University system administrators manage scoped public creator approval history", async () => {
  const { stack, sql, workspace, outside, ownerToken } = surveyFixture();
  const origin = stack.baseUrl();
  const admin = randomUUID();
  const peer = randomUUID();
  const foreignApproval = randomUUID();
  const creator = sql(
    `SELECT user_id FROM public.workspace_memberships WHERE workspace_id = '${workspace}'`,
  );
  sql(`
    INSERT INTO public.users (id, display_name) VALUES
      ('${admin}', 'Synthetic approvals administrator'),
      ('${peer}', 'Synthetic second approvals administrator');
    INSERT INTO public.system_administrators (user_id) VALUES ('${admin}'), ('${peer}');
    INSERT INTO public.institutional_principal_bindings (issuer, subject, user_id) VALUES
      ('${universityIssuer}', 'approval-admin-api', '${admin}'),
      ('${universityIssuer}', 'approval-peer-api', '${peer}'),
      ('${universityIssuer}', 'approval-member-api', '${creator}');
    INSERT INTO public.public_creator_approvals (issuer, subject, user_id, workspace_id, approved_by)
      VALUES ('${publicCreatorIssuer}', 'approval-existing-api', '${creator}', '${workspace}', '${admin}');
    INSERT INTO public.public_creator_approvals (id, issuer, subject, user_id, workspace_id, approved_by)
      VALUES ('${foreignApproval}', 'https://retired.synthetic.test', 'retired-provider-subject', '${creator}', '${workspace}', '${admin}');
  `);

  async function signIn(kind: "university" | "public", subject: string) {
    const result = await signedBrowserProof(origin, kind, subject);
    assert.equal(result.status, 303);
    assert.ok(result.proof);
    return result.proof;
  }
  const adminProof = await signIn("university", "approval-admin-api");
  const peerProof = await signIn("university", "approval-peer-api");
  const memberProof = await signIn("university", "approval-member-api");
  const publicProof = await signIn("public", "approval-existing-api");
  const route = origin + "/api/v1/admin/public-creator-approvals";
  const list = (proof: string) => fetch(route, { headers: { Cookie: proof } });
  const change = (body: object, proof = adminProof, requestOrigin = origin) =>
    fetch(route, {
      method: "POST",
      headers: {
        Cookie: proof,
        Origin: requestOrigin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const approve = {
    action: "approve",
    subject: "approval-new-api",
    userId: creator,
    workspaceId: workspace,
  };

  const starting = await list(adminProof);
  assert.equal(starting.status, 200);
  assert.equal(starting.headers.get("cache-control"), "no-store");
  const initial = await starting.json();
  assert.equal(initial.issuer, publicCreatorIssuer);
  assert.ok(
    initial.approvals.every(
      ({ issuer }: { issuer: string }) => issuer === publicCreatorIssuer,
    ),
  );
  assert.equal(
    (await change({ action: "revoke", approvalId: foreignApproval })).status,
    404,
  );
  assert.equal(
    sql(
      `SELECT revoked_at IS NULL FROM public.public_creator_approvals WHERE id = '${foreignApproval}'`,
    ),
    "t",
  );
  assert.equal(
    initial.approvals.filter(
      ({ subject }: { subject: string }) => subject === "approval-existing-api",
    ).length,
    1,
  );
  assert.equal((await fetch(route)).status, 401);
  assert.equal(
    (await fetch(route, { headers: { Authorization: "Bearer " + ownerToken } }))
      .status,
    401,
  );
  const forbidden = await list(memberProof);
  assert.equal(forbidden.status, 403);
  assert.doesNotMatch(await forbidden.text(), /approval-existing-api/);
  assert.equal((await change(approve, memberProof)).status, 403);
  assert.equal((await list(publicProof)).status, 401);
  assert.equal((await change(approve, publicProof)).status, 401);
  assert.equal(
    (await change(approve, adminProof, "https://other.synthetic.test")).status,
    403,
  );
  assert.equal(
    (await change({ ...approve, issuer: "https://other.synthetic.test" }))
      .status,
    400,
  );
  assert.equal(
    (await change({ ...approve, subject: " invalid-subject " })).status,
    400,
  );
  assert.equal(
    (await change({ ...approve, workspaceId: outside })).status,
    400,
  );
  assert.equal(
    (await change({ ...approve, userId: randomUUID() })).status,
    400,
  );

  const attempts = await Promise.all([
    change(approve),
    change(approve, peerProof),
  ]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 409]);
  const { approval } = await attempts
    .find(({ status }) => status === 201)!
    .json();
  const approver = attempts[0].status === 201 ? admin : peer;
  assert.deepEqual(approval, {
    id: approval.id,
    issuer: publicCreatorIssuer,
    subject: approve.subject,
    userId: creator,
    workspaceId: workspace,
    approvedBy: approver,
    approvedAt: approval.approvedAt,
    revokedBy: null,
    revokedAt: null,
  });
  assert.ok(Number.isFinite(Date.parse(approval.approvedAt)));
  assert.equal(
    sql(`SELECT count(*) FROM public.public_creator_approvals
      WHERE issuer = '${publicCreatorIssuer}' AND subject = '${approve.subject}' AND revoked_at IS NULL`),
    "1",
  );
  const granted = await signIn("public", approve.subject);
  const active = (proof: string) =>
    fetch(origin + "/api/v1/browser-session", { headers: { Cookie: proof } });
  assert.equal((await active(granted)).status, 200);
  const revoke = { action: "revoke", approvalId: approval.id };
  const first = await change(revoke, adminProof);
  assert.equal(first.status, 200);
  const revoked = (await first.json()).approval;
  assert.equal(revoked.revokedBy, admin);
  assert.ok(Number.isFinite(Date.parse(revoked.revokedAt)));
  const replay = await change(revoke, peerProof);
  assert.equal(replay.status, 200);
  assert.deepEqual((await replay.json()).approval, revoked);
  assert.equal(
    sql(`SELECT approved_by || '|' || revoked_by || '|' || workspace_id
      FROM public.public_creator_approvals WHERE id = '${approval.id}'`),
    [approver, admin, workspace].join("|"),
  );
  assert.equal((await active(granted)).status, 401);
  assert.equal(
    (await signedBrowserProof(origin, "public", approve.subject)).status,
    401,
  );

  const again = await change(approve);
  assert.equal(again.status, 201);
  const replacement = (await again.json()).approval;
  assert.notEqual(replacement.id, approval.id);
  const history = (await (await list(adminProof)).json()).approvals.filter(
    ({ subject }: { subject: string }) => subject === approve.subject,
  );
  assert.deepEqual(history, [replacement, revoked]);
  assert.equal((await active(granted)).status, 401);
  assert.equal(
    (await active(await signIn("public", approve.subject))).status,
    200,
  );
  assert.equal(
    sql(`SELECT has_any_column_privilege('helpinsights_app', 'public.public_creator_approvals', 'SELECT, INSERT, UPDATE')
      OR has_table_privilege('helpinsights_app', 'public.public_creator_approvals', 'DELETE, TRUNCATE')`),
    "f",
  );
  assert.equal(
    sql(
      `SELECT count(*) FROM public.creator_tool_audit WHERE actor_id IN ('${admin}', '${peer}')`,
    ),
    "0",
  );

  sql(`DELETE FROM public.system_administrators WHERE user_id = '${admin}'`);
  assert.equal((await list(adminProof)).status, 403);
  assert.equal(
    (await change({ action: "revoke", approvalId: replacement.id })).status,
    403,
  );
});
