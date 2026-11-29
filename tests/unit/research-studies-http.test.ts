import assert from "node:assert/strict";
import test from "node:test";
import { syntheticStudiesEnabled } from "../../apps/api/research-studies.ts";

test("research studies require a synthetic test deployment and explicit operator opt-in", () => {
  assert.equal(syntheticStudiesEnabled({}), false);
  assert.equal(syntheticStudiesEnabled({ NODE_ENV: "test" }), false);
  assert.equal(
    syntheticStudiesEnabled({
      NODE_ENV: "production",
      HELPINSIGHTS_DEV_RESEARCH_STUDIES: "synthetic",
    }),
    false,
  );
  assert.equal(
    syntheticStudiesEnabled({
      NODE_ENV: "test",
      HELPINSIGHTS_DEV_RESEARCH_STUDIES: "synthetic",
    }),
    true,
  );
});
