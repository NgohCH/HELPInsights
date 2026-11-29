import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { researchJobCrypto } from "../../packages/research/export-job-crypto.ts";

test("job ciphertext and expiring download signatures bind to their own job and deadline", () => {
  const codec = researchJobCrypto(randomBytes(32).toString("hex"));
  const id = randomUUID(),
    other = randomUUID(),
    expires = "2026-12-01T00:00:00.000Z";
  const plain = Buffer.from("Synthetic ZIP observation");
  const sealed = codec.seal(id, plain);
  assert.ok(!sealed.includes(plain));
  assert.deepEqual(codec.open(id, sealed), plain);
  assert.notDeepEqual(codec.seal(id, plain), sealed);
  assert.throws(() => codec.open(other, sealed));
  const tag = codec.sign(id, expires);
  assert.equal(codec.valid(id, expires, tag), true);
  assert.equal(codec.valid(other, expires, tag), false);
  assert.equal(codec.valid(id, "2026-12-02T00:00:00.000Z", tag), false);
});
