import assert from "node:assert/strict";
import test from "node:test";
import { syntheticInvitationLinksEnabled } from "../../apps/api/survey-invitations.ts";

test("synthetic invitation links require explicit opt-in in the test runtime", () => {
  const flag = { HELPINSIGHTS_SYNTHETIC_INVITATION_LINKS: "1" };
  assert.equal(syntheticInvitationLinksEnabled({ NODE_ENV: "test" }), false);
  assert.equal(
    syntheticInvitationLinksEnabled({ NODE_ENV: "development", ...flag }),
    false,
  );
  assert.equal(
    syntheticInvitationLinksEnabled({ NODE_ENV: "production", ...flag }),
    false,
  );
  assert.equal(
    syntheticInvitationLinksEnabled({ NODE_ENV: "test", ...flag }),
    true,
  );
});
