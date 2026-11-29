import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export function researchJobCrypto(seed: string) {
  if (!/^[a-f0-9]{64}$/.test(seed))
    throw new Error("Invalid synthetic research export key");
  const key = (use: string) =>
    Buffer.from(
      hkdfSync(
        "sha256",
        Buffer.from(seed, "hex"),
        "HELPInsights research jobs v1",
        use,
        32,
      ),
    );
  const encryption = key("encryption"),
    signing = key("download");
  const sign = (id: string, expiresAt: string) =>
    createHmac("sha256", signing)
      .update(JSON.stringify([id, expiresAt]))
      .digest("base64url");
  return {
    seal(id: string, bytes: Buffer) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", encryption, nonce);
      cipher.setAAD(Buffer.from(id));
      const content = Buffer.concat([cipher.update(bytes), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), content]);
    },
    open(id: string, bytes: Buffer) {
      const cipher = createDecipheriv(
        "aes-256-gcm",
        encryption,
        bytes.subarray(0, 12),
      );
      cipher.setAAD(Buffer.from(id));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
    },
    sign,
    valid(id: string, expiresAt: string, signature: string) {
      return (
        /^[a-zA-Z0-9_-]{43}$/.test(signature) &&
        timingSafeEqual(
          Buffer.from(signature),
          Buffer.from(sign(id, expiresAt)),
        )
      );
    },
  };
}
export type ResearchJobCrypto = ReturnType<typeof researchJobCrypto>;
export function syntheticResearchJobCrypto(env: NodeJS.ProcessEnv) {
  return env.NODE_ENV === "test" && env.HELPINSIGHTS_TEST_RESEARCH_EXPORT_KEY
    ? researchJobCrypto(env.HELPINSIGHTS_TEST_RESEARCH_EXPORT_KEY)
    : null;
}
