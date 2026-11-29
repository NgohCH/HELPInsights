import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { unzipSync, strFromU8 } from "fflate";
import {
  assignResearchArm,
  scoreResearchScale,
  validateResearchConfig,
  validateResearchWaveAnswers,
  type ResearchWaveRow,
} from "../../packages/research/analysis.ts";
import {
  createResearchExport,
  ResearchExportLimitError,
} from "../../packages/research/export.ts";

import {
  config,
  rows,
  a,
  b,
  largeConfig,
  largeRows,
} from "./research-analysis-fixture.ts";

test("research scoring uses the full item bounds and declared incomplete-case policy", () => {
  const [sum, mean] = config.scales;
  assert.equal(
    scoreResearchScale(sum, config.items, { clarity: 4, difficulty: 2 }),
    8,
  );
  assert.equal(scoreResearchScale(mean, config.items, { difficulty: 1 }), 5);
  assert.equal(scoreResearchScale(sum, config.items, { difficulty: 1 }), null);
  assert.equal(scoreResearchScale(mean, config.items, {}), null);
  assert.equal(
    scoreResearchScale({ ...sum, minAnswered: 1 }, config.items, {
      difficulty: 3,
    }),
    3,
  );
  assert.throws(() =>
    validateResearchConfig({
      ...config,
      items: [
        ...config.items,
        { code: "arm_label", label: "Another field", min: 0, max: 8 },
      ],
    }),
  );
  assert.deepEqual(
    validateResearchWaveAnswers(config, { hours: 0, difficulty: null }),
    { hours: 0, difficulty: null },
  );
  assert.throws(() => validateResearchWaveAnswers(config, { difficulty: 0 }));
  assert.throws(() => validateResearchWaveAnswers(config, { realName: 3 }));
  assert.throws(() =>
    validateResearchConfig({ ...config, arms: ["Seminar", "Seminar"] }),
  );
  assert.throws(() =>
    validateResearchConfig({ ...config, scales: [{ ...sum, minAnswered: 3 }] }),
  );
  assert.throws(() =>
    validateResearchConfig({
      ...config,
      scales: [{ ...sum, items: [sum.items[0], sum.items[0]] }],
    }),
  );
});
test("a seed and study-only key reproduce the allocation across waves", () => {
  assert.equal(assignResearchArm(config, a), "Workshop");
  assert.equal(assignResearchArm(config, b), "Seminar");
  assert.equal(
    assignResearchArm(
      { ...config, studyId: config.studyId.toUpperCase() },
      a.toUpperCase(),
    ),
    "Workshop",
  );
});
test("representable extreme means and cancellation survive intermediate overflow, and unrepresentable sums fail design validation", () => {
  const {
    items,
    scales: [mean, sum],
  } = largeConfig;
  const observations = largeRows.map((row) => row.answers);
  assert.deepEqual(
    observations.map((answers) => scoreResearchScale(mean, items, answers)),
    [1e308, 0, 1e308 / 3],
  );
  assert.equal(scoreResearchScale(sum, items, observations[2]), 1e308);
  assert.doesNotThrow(() => validateResearchConfig(largeConfig));
  assert.throws(
    () =>
      validateResearchConfig({
        ...largeConfig,
        scales: [{ ...sum, minAnswered: 1 }],
      }),
    /sum/i,
  );
});
test("variable names must have distinct SPSS dictionary aliases", () => {
  const items = ["v7_a", "long_name_one", "long_name_two"].map((code) => ({
    code,
    label: code,
    min: 0,
    max: 5,
  }));
  assert.throws(
    () => validateResearchConfig({ ...config, items, scales: [] }),
    /SPSS/,
  );
  assert.doesNotThrow(() =>
    validateResearchConfig({ ...config, items: items.slice(0, 2), scales: [] }),
  );
});
test("an empty snapshot keeps the full dictionary, wave hashes and zero cases", async () => {
  const hashes = { "1": "b".repeat(64), "2": "3".repeat(64) };
  const files = unzipSync(createResearchExport(config, [], hashes));
  const manifest = JSON.parse(strFromU8(files["manifest.json"]));
  assert.equal(manifest.rowCount, 0);
  assert.equal(manifest.participantCount, 0);
  assert.deepEqual(
    manifest.waves,
    config.waves.map((w) => ({
      ...w,
      publishedSha256: hashes[String(w.wave) as keyof typeof hashes],
    })),
  );
  assert.equal(strFromU8(files["research.csv"]).trim().split("\n").length, 1);
  const { SavBufferReader } = createRequire(import.meta.url)("sav-reader");
  const sav = new SavBufferReader(Buffer.from(files["research.sav"]));
  await sav.open();
  assert.equal(sav.meta.sysvars.length, 9);
  assert.deepEqual(await sav.readAllRows(true), []);
  for (const invalid of [
    { "1": hashes[1] },
    { ...hashes, "2": "invalid" },
    { ...hashes, "3": hashes[2] },
  ]) {
    assert.throws(
      () => createResearchExport(config, [], invalid as Record<string, string>),
      /hash/i,
    );
  }
});
test("row and cell limits are checked before building an export", () => {
  assert.throws(
    () => createResearchExport(config, Array(10001).fill(rows[0])),
    ResearchExportLimitError,
  );
  const items = Array.from({ length: 128 }, (_, i) => ({
    code: "q" + i,
    label: "Q" + i,
    min: 0,
    max: 1,
  }));
  assert.throws(
    () =>
      createResearchExport(
        { ...config, items, scales: [] },
        Array(1894).fill(rows[0]),
      ),
    ResearchExportLimitError,
  );
});
test("the reproducible labelled SAV, R data and manifest agree with independent golden rows", async () => {
  const archive = createResearchExport(config, rows);
  const files = unzipSync(archive);
  assert.deepEqual(archive, createResearchExport(config, [...rows].reverse()));
  assert.deepEqual(Object.keys(files).sort(), [
    "codebook.json",
    "import.R",
    "manifest.json",
    "research.csv",
    "research.sav",
  ]);
  const csv = strFromU8(files["research.csv"]);
  const names = [
    "participant_key",
    "wave",
    "survey_version_id",
    "arm",
    "clarity",
    "difficulty",
    "hours",
    "clarity_sum",
    "clarity_avg",
  ];
  const baseline = config.waves[0].surveyVersionId,
    follow = config.waves[1].surveyVersionId;
  const expected = [
    [a, 1, baseline, 2, 4, 2, 0, 8, 4],
    [a, 2, follow, 2, null, 1, 2.5, null, 5],
    [b, 1, baseline, 1, null, null, null, null, null],
  ];
  assert.deepEqual(csv.split("\r\n"), [
    names.join(","),
    ...expected.map((values) => values.join(",")),
    "",
  ]);
  const { SavBufferReader } = createRequire(import.meta.url)("sav-reader");
  const sav = new SavBufferReader(Buffer.from(files["research.sav"]));
  await sav.open();
  assert.deepEqual(
    sav.meta.sysvars.map((v: { name: string }) => v.name),
    names,
  );
  assert.equal(
    sav.meta.sysvars.find((v: { name: string }) => v.name === "clarity_sum")
      .label,
    "Clarity total",
  );
  assert.deepEqual(sav.meta.getValueLabels("arm"), [
    { val: 1, label: "Seminar" },
    { val: 2, label: "Workshop" },
  ]);
  assert.deepEqual(sav.meta.getValueLabels("clarity"), [
    { val: 1, label: "Strongly disagree" },
    { val: 5, label: "Strongly agree" },
  ]);
  // The independent reader returns the documented IEEE SPSS system-missing sentinel.
  const decoded = (await sav.readAllRows(true)) as Record<
    string,
    string | number
  >[];
  assert.deepEqual(
    decoded.map((record) =>
      names.map((n) => (record[n] === -Number.MAX_VALUE ? null : record[n])),
    ),
    expected,
  );
  const codebook = JSON.parse(strFromU8(files["codebook.json"]));
  assert.deepEqual(
    codebook.columns.map((column: { name: string }) => column.name),
    names,
  );
  assert.deepEqual(
    codebook.columns.map((column: { measure: string }) => column.measure),
    [
      "nominal",
      "ordinal",
      "nominal",
      "nominal",
      "ordinal",
      "scale",
      "scale",
      "scale",
      "scale",
    ],
  );
  assert.deepEqual(codebook.missing, {
    csv: "blank",
    sav: "system-missing",
    r: "NA",
  });
  const manifest = JSON.parse(strFromU8(files["manifest.json"]));
  assert.deepEqual(manifest.waves, config.waves);
  assert.deepEqual(manifest.scales, config.scales);
  assert.equal(manifest.participantCount, 2);
  assert.equal(manifest.rowCount, 3);
  for (const [name, content] of Object.entries(files)) {
    assert.equal(
      Buffer.from(content).includes(Buffer.from(config.assignmentSeed)),
      false,
    );
    if (name !== "manifest.json")
      assert.equal(
        manifest.checksums[name],
        createHash("sha256").update(content).digest("hex"),
      );
  }
  assert.throws(() => createResearchExport(config, [rows[0], rows[0]]));
  assert.throws(() => createResearchExport(config, [{ ...rows[0], wave: 99 }]));
  assert.throws(() =>
    createResearchExport(config, [
      { ...rows[0], externalCode: "should-not-export" } as ResearchWaveRow,
    ]),
  );
});
