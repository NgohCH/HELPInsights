import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

function runChecklist(lines: string[], flags: string[] = []) {
  const script = fileURLToPath(
    new URL("../../scripts/deployment-checklist.ts", import.meta.url),
  );
  const result = spawnSync(process.execPath, [script, ...flags], {
    encoding: "utf8",
    input: lines.join("\n") + "\n",
    timeout: 5_000,
  });
  assert.ifError(result.error);
  const line = result.stdout
    .split(/\r?\n/)
    .find((line) => line.startsWith("DEPLOYMENT_CHECKLIST "));
  assert.ok(line, "Expected a structured deployment checklist receipt");
  return {
    receipt: JSON.parse(line.slice("DEPLOYMENT_CHECKLIST ".length)),
    status: result.status,
    stdout: result.stdout,
  };
}

test("a public deployment can be reviewed when required checks pass and optional integrations are off", () => {
  const { receipt, status, stdout } = runChecklist([
    "public",
    "no",
    "pass",
    "pass",
    "pass",
    "pass",
    "pass",
    "pass",
  ]);
  assert.equal(status, 0);
  assert.equal(receipt.status, "READY_FOR_REVIEW");
  assert.equal(Object.hasOwn(receipt, "release"), false);
  assert.equal(receipt.evidence, "operator-attestation");
  assert.equal(receipt.activation, "not-performed");
  assert.equal(
    receipt.checks.find(({ id }: { id: string }) => id === "integrations")
      .status,
    "skipped",
  );
  assert.match(stdout, /authorised creator/i);
  assert.match(stdout, /approved Entra tenant/i);
  assert.match(stdout, /first administrator/i);
  assert.match(stdout, /without University sign-in/i);
});

test("an enabled integration cannot skip its check and a failed check blocks review", () => {
  const { receipt, status, stdout } = runChecklist([
    "university",
    "yes",
    "pass",
    "pass",
    "pass",
    "pass",
    "skip",
    "fail",
    "pass",
    "pass",
  ]);
  assert.equal(status, 1);
  assert.equal(receipt.status, "BLOCKED");
  assert.equal(
    receipt.checks.find(({ id }: { id: string }) => id === "integrations")
      .status,
    "failed",
  );
  assert.match(stdout, /ineligible account/i);
  assert.match(stdout, /approved eligibility rule/i);
  assert.match(stdout, /Enter pass or fail/i);
});

test("partial input is incomplete and unrecognised values are never echoed in the receipt", () => {
  const { receipt, status, stdout } = runChecklist([
    "SAMPLE_SECRET_VALUE",
    "both",
    "no",
    "pass",
  ]);
  assert.equal(status, 1);
  assert.equal(receipt.status, "INCOMPLETE");
  assert.equal(
    receipt.checks.find(({ id }: { id: string }) => id === "identity").status,
    "pending",
  );
  assert.doesNotMatch(stdout, /SAMPLE_SECRET_VALUE/);
});

test("a combined audience requires both public and University acceptance checks", () => {
  const { receipt, status, stdout } = runChecklist([
    "both",
    "no",
    "pass",
    "pass",
    "pass",
    "pass",
    "pass",
    "pass",
  ]);
  assert.equal(status, 0);
  assert.equal(receipt.audience, "both");
  assert.match(stdout, /without University sign-in/i);
  assert.match(stdout, /ineligible account/i);
  assert.match(stdout, /approved eligibility rule/i);
});

test("enabling public creators and Classroom adds two required readiness checks", () => {
  const { receipt, status, stdout } = runChecklist(
    ["both", "no", ...Array<string>(8).fill("pass")],
    ["--public-creators", "--classroom"],
  );
  assert.equal(status, 0);
  assert.deepEqual(receipt.components, {
    publicCreators: true,
    classroom: true,
    gameShow: false,
    formalAssessment: false,
  });
  assert.equal(
    receipt.checks.find(({ id }: { id: string }) => id === "public-creators")
      .status,
    "passed",
  );
  assert.equal(
    receipt.checks.find(({ id }: { id: string }) => id === "classroom").status,
    "passed",
  );
  assert.match(stdout, /provider issuer.*redirect/i);
  assert.match(stdout, /revok.*existing public creator session/i);
  assert.match(stdout, /WebSocket/i);
  assert.match(stdout, /private.*score/i);
});

test("a failed or unanswered enabled readiness check cannot be skipped", () => {
  const { receipt, status } = runChecklist(
    ["both", "no", "pass", "pass", "pass", "fail", "pass"],
    ["--public-creators", "--classroom"],
  );
  assert.equal(status, 1);
  assert.equal(receipt.status, "BLOCKED");
  assert.equal(
    receipt.checks.find(({ id }: { id: string }) => id === "public-creators")
      .status,
    "failed",
  );
  assert.equal(
    receipt.checks.find(({ id }: { id: string }) => id === "classroom").status,
    "pending",
  );
});

test("a checklist without optional feature flags leaves their checks skipped", () => {
  const { receipt, status, stdout } = runChecklist([
    "public",
    "no",
    ...Array<string>(6).fill("pass"),
  ]);
  assert.equal(status, 0);
  assert.doesNotMatch(stdout, /Formal Assessment/i);
  assert.deepEqual(receipt.components, {
    publicCreators: false,
    classroom: false,
    gameShow: false,
    formalAssessment: false,
  });
  for (const id of [
    "public-creators",
    "classroom",
    "game-show",
    "formal-assessment",
  ])
    assert.equal(
      receipt.checks.find((check: { id: string }) => check.id === id).status,
      "skipped",
    );
});

test("Formal Assessment adds University policy, proxy, private release and recovery checks", () => {
  const { receipt, status, stdout } = runChecklist(
    ["university", "no", ...Array<string>(7).fill("pass")],
    ["--formal-assessment"],
  );
  assert.equal(status, 0);
  assert.equal(receipt.status, "READY_FOR_REVIEW");
  assert.equal(receipt.components.formalAssessment, true);
  assert.equal(
    receipt.checks.find(({ id }: { id: string }) => id === "formal-assessment")
      .status,
    "passed",
  );
  assert.equal(Object.hasOwn(receipt, "release"), false);
  assert.equal(receipt.evidence, "operator-attestation");
  assert.equal(receipt.activation, "not-performed");
  assert.match(stdout, /University provider/i);
  assert.match(stdout, /eligibility policy/i);
  assert.match(stdout, /WebSocket.*proxy/i);
  assert.match(stdout, /synthetic participants/i);
  assert.match(stdout, /private score release/i);
  assert.match(stdout, /recover/i);
});

test("Formal Assessment with a public-only audience cannot be ready", () => {
  const { receipt, status, stdout } = runChecklist(
    ["public", "no", ...Array<string>(7).fill("pass")],
    ["--formal-assessment"],
  );
  assert.equal(status, 1);
  assert.equal(receipt.status, "BLOCKED");
  assert.equal(
    receipt.checks.find(({ id }: { id: string }) => id === "formal-assessment")
      .status,
    "failed",
  );
  assert.match(stdout, /Formal Assessment requires a University audience/i);
});

test("a failed or missing Formal Assessment attestation prevents readiness", () => {
  const flags = ["--formal-assessment"];
  const preceding = ["both", "no", ...Array<string>(4).fill("pass")];
  const failed = runChecklist(
    [...preceding, "skip", "fail", "pass", "pass"],
    flags,
  );
  assert.equal(failed.status, 1);
  assert.equal(failed.receipt.status, "BLOCKED");
  assert.equal(
    failed.receipt.checks.find(
      ({ id }: { id: string }) => id === "formal-assessment",
    ).status,
    "failed",
  );
  assert.match(failed.stdout, /Enter pass or fail/i);
  const missing = runChecklist(preceding, flags);
  assert.equal(missing.status, 1);
  assert.equal(missing.receipt.status, "INCOMPLETE");
  assert.equal(
    missing.receipt.checks.find(
      ({ id }: { id: string }) => id === "formal-assessment",
    ).status,
    "pending",
  );
});

test("Formal Assessment combines with existing optional checklist components", () => {
  const { receipt, status } = runChecklist(
    ["both", "no", ...Array<string>(9).fill("pass")],
    ["--public-creators", "--classroom", "--formal-assessment"],
  );
  assert.equal(status, 0);
  assert.deepEqual(receipt.components, {
    publicCreators: true,
    classroom: true,
    gameShow: false,
    formalAssessment: true,
  });
  for (const id of ["public-creators", "classroom", "formal-assessment"])
    assert.equal(
      receipt.checks.find((check: { id: string }) => check.id === id).status,
      "passed",
    );
});

test("Game Show requires explicit evidence of admission, reconnect and private release", () => {
  const flags = ["--game-show"];
  const preceding = ["public", "no", ...Array<string>(4).fill("pass")];
  for (const [answer, status, check] of [
    [[], "INCOMPLETE", "pending"],
    [["skip", "fail", "pass", "pass"], "BLOCKED", "failed"],
    [["pass", "pass", "pass"], "READY_FOR_REVIEW", "passed"],
  ] as const) {
    const run = runChecklist([...preceding, ...answer], flags);
    assert.equal(run.status, check === "passed" ? 0 : 1);
    assert.equal(run.receipt.status, status);
    assert.equal(run.receipt.components.gameShow, true);
    assert.equal(
      run.receipt.checks.find(({ id }: { id: string }) => id === "game-show")
        .status,
      check,
    );
    assert.equal(run.receipt.activation, "not-performed");
    assert.match(run.stdout, /expired PIN/i);
    assert.match(
      run.stdout,
      /PIN, QR preview and download disappear.*guest join link remains/i,
    );
    assert.match(run.stdout, /WebSocket.*proxy/i);
    assert.match(run.stdout, /restart.*reconnect/i);
    assert.match(run.stdout, /release.*own score/i);
  }
});

test("a rehearsal can identify its target and immutable release, including on interruption", () => {
  const digest = "sha256:" + "ab".repeat(32);
  const flags = [
    "--target=synthetic-campus",
    "--release-digest=" + digest,
    "--classroom",
  ];
  for (const [input, status] of [
    [["both", "no", ...Array<string>(7).fill("pass")], "READY_FOR_REVIEW"],
    [["both", "no", "fail"], "BLOCKED"],
    [["both", "no"], "INCOMPLETE"],
  ] as const) {
    const run = runChecklist([...input], flags);
    assert.deepEqual(run.receipt.release, {
      target: "synthetic-campus",
      digest,
    });
    assert.equal(run.receipt.status, status);
    assert.equal(run.status, status === "READY_FOR_REVIEW" ? 0 : 1);
    assert.equal(run.receipt.activation, "not-performed");
  }
});

test("release metadata must be provided once as a pair without echoing invalid input", () => {
  const digest = "--release-digest=sha256:" + "ab".repeat(32);
  const target = "--target=synthetic-campus";
  for (const flags of [
    [target],
    [digest],
    [target, target, digest],
    [target, digest, digest],
    ["--target=https://example.invalid/SAMPLE_SECRET", digest],
    [target, "--release-digest=SAMPLE_SECRET"],
  ]) {
    const run = spawnSync(
      process.execPath,
      [
        fileURLToPath(
          new URL("../../scripts/deployment-checklist.ts", import.meta.url),
        ),
        ...flags,
      ],
      {
        input: "",
        encoding: "utf8",
        timeout: 5000,
      },
    );
    assert.equal(run.status, 2);
    assert.doesNotMatch(
      run.stdout + run.stderr,
      /SAMPLE_SECRET|DEPLOYMENT_CHECKLIST /,
    );
    assert.match(run.stderr, /target.*digest/i);
  }
});
