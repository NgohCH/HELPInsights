import { createInterface } from "node:readline";

const flags = process.argv.slice(2);
const optionalFlags = [
  "--public-creators",
  "--classroom",
  "--game-show",
  "--formal-assessment",
];
const usage =
  "corepack pnpm deploy:checklist " +
  optionalFlags.map((flag) => "[" + flag + "]").join(" ") +
  " [--target=ALIAS --release-digest=sha256:HEX]";
if (flags.includes("--help")) {
  console.log(usage);
  process.exit(0);
}
const targets = flags.filter((flag) => flag.startsWith("--target="));
const digests = flags.filter((flag) => flag.startsWith("--release-digest="));
let release: { target: string; digest: string } | undefined;
if (targets.length || digests.length) {
  const target = targets[0]?.slice("--target=".length) ?? "";
  const digest = digests[0]?.slice("--release-digest=".length) ?? "";
  if (
    targets.length !== 1 ||
    digests.length !== 1 ||
    !/^[a-z][a-z0-9-]{0,31}$/.test(target) ||
    !/^sha256:[a-f0-9]{64}$/.test(digest)
  ) {
    console.error(
      "Provide one target alias (1–32 lowercase letters, digits or hyphens, starting with a letter) and one release digest (sha256: followed by 64 lowercase hexadecimal digits).",
    );
    process.exit(2);
  }
  release = { target, digest };
}
if (
  flags.some(
    (flag) =>
      !optionalFlags.includes(flag) &&
      !targets.includes(flag) &&
      !digests.includes(flag),
  )
) {
  console.error("Unknown checklist option. Use " + usage);
  process.exit(2);
}
const components = {
  publicCreators: flags.includes("--public-creators"),
  classroom: flags.includes("--classroom"),
  gameShow: flags.includes("--game-show"),
  formalAssessment: flags.includes("--formal-assessment"),
};

const terminal = createInterface({ input: process.stdin, crlfDelay: Infinity });
const answers = terminal[Symbol.asyncIterator]();

async function ask<const Choice extends string>(
  prompt: string,
  choices: readonly Choice[],
): Promise<Choice | undefined> {
  console.log(prompt);
  for (;;) {
    const next = await answers.next();
    if (next.done) return undefined;
    const answer = choices.find(
      (choice) => choice === next.value.trim().toLowerCase(),
    );
    if (answer !== undefined) return answer;
    console.log("Enter " + choices.join(" or ") + ".");
  }
}

console.log("HELPInsights deployment readiness checklist");
console.log(
  "Use pass after reviewing evidence for the target environment. Enter only the listed choices.",
);

const audience = await ask("Survey audience (public, university, both)", [
  "public",
  "university",
  "both",
]);
const integrations =
  audience &&
  (await ask("Are approved external API integrations enabled (yes, no)?", [
    "yes",
    "no",
  ]));

const incompatibleFormalAudience =
  components.formalAssessment && audience === "public";
if (incompatibleFormalAudience) {
  console.log(
    "Formal Assessment requires a University audience. Select University or both for that target.",
  );
}

const audienceChecks = [
  audience !== "university"
    ? "Submit to a public survey without University sign-in."
    : "",
  audience !== "public"
    ? "Verify the approved eligibility rule. Confirm an eligible University account can submit and an ineligible account is denied."
    : "",
]
  .filter(Boolean)
  .join(" ");

const steps = [
  [
    "host",
    "Verify release digest, supported host and runtime, DNS, HTTPS, database, storage and network readiness.",
  ],
  [
    "configuration",
    "Verify the environment, public URL, database and backup settings, operator ownership and protected secret references.",
  ],
  [
    "identity",
    "Verify the approved Entra tenant and application, redirect URLs, MFA enforcement and the first administrator. Confirm an authorised creator can publish and a signed-in user without authoring authority is denied.",
  ],
  [
    "public-creators",
    "Verify the approved public provider issuer, exact HTTPS redirect, protected credentials and an approved owner or editor in one workspace. Verify an unapproved identity stays out, revoke an existing public creator session, and confirm restricted tools are denied.",
    components.publicCreators,
  ],
  ["audience", audienceChecks],
  [
    "classroom",
    "Verify HTTPS and WebSocket upgrade through the target proxy. Use a synthetic University presenter and two synthetic participants to prove the room survives reconnect, feedback stays private until the presenter reveals it and each participant sees only their own private score.",
    components.classroom,
  ],
  [
    "game-show",
    "Verify the Game Show prerequisites in the deployment guide and HTTPS WebSocket upgrades through the target proxy. Confirm an expired PIN refuses new guests. On the presenter screen, verify the PIN, QR preview and download disappear and the manual guest join link remains. After an app restart, reconnect two synthetic guests to the same room and verify the question deadline and submitted answers persist. End the game, confirm scores stay hidden, then release scores and verify each guest sees only their own score.",
    components.gameShow,
  ],
  [
    "formal-assessment",
    "Verify the approved University provider and pinned eligibility policy. Confirm an ineligible signed-in user cannot join. Verify HTTPS and WebSocket upgrades through the target proxy. Use synthetic participants to verify scores stay hidden until the presenter releases them after ending. Verify private score release and confirm each learner recovers the same attempt and only their own score after an app restart.",
    components.formalAssessment,
  ],
  [
    "integrations",
    "For each enabled client, verify its owner, permissions, workspace scope, a permitted API call and an out-of-scope denial.",
    integrations !== "no",
  ],
  [
    "recovery",
    "Review the migration plan, verify a backup restore and run a synthetic survey through publication, response and export.",
  ],
  [
    "release",
    "Confirm the release owner and record the evidence for review. Check the applicable University research clearance and consent process.",
  ],
] as const;

const checks: {
  id: (typeof steps)[number][0];
  status: "pending" | "passed" | "failed" | "skipped";
}[] = steps.map(([id, , enabled]) => ({
  id,
  status:
    enabled === false
      ? "skipped"
      : id === "formal-assessment" && incompatibleFormalAudience
        ? "failed"
        : "pending",
}));

try {
  if (integrations !== undefined) {
    for (const [index, [, prompt]] of steps.entries()) {
      if (checks[index].status !== "pending") continue;
      const answer = await ask(prompt + " (pass, fail)", ["pass", "fail"]);
      if (answer === undefined) break;
      checks[index].status = answer === "pass" ? "passed" : "failed";
    }
  }
} finally {
  terminal.close();
}

const status = checks.some((check) => check.status === "failed")
  ? "BLOCKED"
  : checks.some((check) => check.status === "pending")
    ? "INCOMPLETE"
    : "READY_FOR_REVIEW";

console.log(
  "DEPLOYMENT_CHECKLIST " +
    JSON.stringify({
      status,
      audience: audience ?? null,
      integrations: integrations ?? null,
      components,
      ...(release && { release }),
      evidence: "operator-attestation",
      activation: "not-performed",
      checks,
    }),
);
if (status !== "READY_FOR_REVIEW") process.exitCode = 1;
