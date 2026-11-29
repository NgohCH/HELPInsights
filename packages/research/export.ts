import { createHash } from "node:crypto";
import {
  writeSav,
  ReadStatType,
  ReadStatMeasure,
  type WriteVariable,
  type WriteValueLabel,
} from "@irbisadm/statfmt";
import { zipSync, strToU8 } from "fflate";
import { object, uuid, InvalidInput } from "../survey-runtime/definition.ts";
import {
  assignResearchArm,
  assignmentAlgorithm,
  researchContextColumns,
  scoreValidatedResearchScale,
  validateResearchWaveAnswers,
  validateResearchConfig,
  type ResearchAnalysisConfig,
  type ResearchWaveRow,
  type ResearchScale,
} from "./analysis.ts";

type Column = {
  name: string;
  label: string;
  kind: "text" | "integer" | "number";
  measure: "nominal" | "ordinal" | "scale";
  labels?: Record<string, string>;
};
function columnsFor(config: ResearchAnalysisConfig): Column[] {
  return [
    {
      name: "participant_key",
      label: "Study-only participant key",
      kind: "text",
      measure: "nominal",
    },
    {
      name: "wave",
      label: "Study wave",
      kind: "integer",
      measure: "ordinal",
      labels: Object.fromEntries(config.waves.map((w) => [w.wave, w.label])),
    },
    {
      name: "survey_version_id",
      label: "Pinned survey publication",
      kind: "text",
      measure: "nominal",
    },
    {
      name: "arm",
      label: "Assigned study arm",
      kind: "integer",
      measure: "nominal",
      labels: Object.fromEntries(config.arms.map((arm, i) => [i + 1, arm])),
    },
    ...config.items.map((item): Column => ({
      name: item.code,
      label: item.label,
      kind: "number",
      // Older stored designs predate explicit measurement levels. Keep their original dictionary.
      measure: item.measure ?? (item.valueLabels ? "ordinal" : "scale"),
      ...(item.valueLabels ? { labels: item.valueLabels } : {}),
    })),
    ...config.scales.map((scale): Column => ({
      name: scale.code,
      label: scale.label,
      kind: "number",
      measure: "scale",
    })),
  ];
}
function rString(value: string) {
  return JSON.stringify(value);
}
function rScoringCheck(scale: ResearchScale, config: ResearchAnalysisConfig) {
  const terms = scale.items.map((member) => {
    const item = config.items.find((i) => i.code === member.code)!;
    const value = "research[[" + rString(member.code) + "]]";
    return member.reverse ? `${item.max} - (${value} - (${item.min}))` : value;
  });
  return `values <- cbind(${terms.join(", ")})
answered <- rowSums(!is.na(values))
score <- ${scale.method === "mean" ? "rowMeans" : "rowSums"}(values, na.rm = TRUE)
score[answered < ${scale.minAnswered}] <- NA_real_
stopifnot(isTRUE(all.equal(as.numeric(score), research[[${rString(scale.code)}]])))`;
}
function importScript(columns: Column[], config: ResearchAnalysisConfig) {
  const classes = columns.map((c) =>
    rString(
      c.kind === "text"
        ? "character"
        : c.kind === "integer"
          ? "integer"
          : "numeric",
    ),
  );
  return `# Run from the extracted bundle directory with Rscript import.R, or source("import.R").
research <- read.csv("research.csv", fileEncoding = "UTF-8", na.strings = "", check.names = FALSE,
  stringsAsFactors = FALSE, colClasses = c(${classes.join(", ")}))
stopifnot(identical(names(research), c(${columns.map((c) => rString(c.name)).join(", ")})))
${config.scales.map((scale) => rScoringCheck(scale, config)).join("\n\n")}
arm_labels <- c(${config.arms.map(rString).join(", ")})
research$arm_label <- factor(research$arm, levels = seq_along(arm_labels), labels = arm_labels)
cat(nrow(research), "participant-wave rows imported; derived scores verified.\\n")
`;
}
const digest = (data: Uint8Array | string) =>
  createHash("sha256").update(data).digest("hex");
const json = (value: unknown) => strToU8(JSON.stringify(value, null, 2) + "\n");

export class ResearchExportLimitError extends Error {}

function publishedWaves(
  config: ResearchAnalysisConfig,
  hashes?: Record<string, string>,
) {
  if (hashes === undefined) return config.waves;
  if (
    hashes === null ||
    typeof hashes !== "object" ||
    Array.isArray(hashes) ||
    Object.keys(hashes).length !== config.waves.length
  ) {
    throw new InvalidInput("Invalid wave publication hash map");
  }
  return config.waves.map((wave) => {
    const hash = hashes[String(wave.wave)];
    if (
      !Object.hasOwn(hashes, wave.wave) ||
      typeof hash !== "string" ||
      !/^[a-f0-9]{64}$/.test(hash)
    ) {
      throw new InvalidInput("Invalid publication hash for wave " + wave.wave);
    }
    return { ...wave, publishedSha256: hash };
  });
}

export function createResearchExport(
  input: ResearchAnalysisConfig,
  records: ResearchWaveRow[],
  waveVersionHashes?: Record<string, string>,
): Buffer {
  const config = validateResearchConfig(input);
  if (!Array.isArray(records))
    throw new InvalidInput("Expected participant-wave records");
  const columnCount =
    researchContextColumns.length + config.items.length + config.scales.length;
  if (records.length > 10000 || records.length * columnCount > 250000)
    throw new ResearchExportLimitError(
      "Research exports support up to 10000 participant-wave rows and 250000 data cells",
    );
  const manifestWaves = publishedWaves(config, waveVersionHashes);
  const columns = columnsFor(config);
  const items = new Map(config.items.map((item) => [item.code, item]));
  const waves = new Map(config.waves.map((wave) => [wave.wave, wave]));
  const participants = new Map<string, number>();
  const seen = new Set<string>();
  const rows = records
    .map((value) => {
      const r = object(value, ["participantKey", "wave", "answers"]);
      const participant = uuid(r.participantKey, "Study participant");
      const wave = typeof r.wave === "number" ? waves.get(r.wave) : undefined;
      if (!wave) throw new InvalidInput("Unknown study wave");
      const cell = participant + "/" + wave.wave;
      if (seen.has(cell))
        throw new InvalidInput("Duplicate participant-wave record");
      seen.add(cell);
      let arm = participants.get(participant);
      if (arm === undefined) {
        arm = config.arms.indexOf(assignResearchArm(config, participant)) + 1;
        participants.set(participant, arm);
      }
      const answers = validateResearchWaveAnswers(config, r.answers);
      return [
        participant,
        wave.wave,
        wave.surveyVersionId,
        arm,
        ...config.items.map((item) => answers[item.code] ?? null),
        ...config.scales.map((scale) =>
          scoreValidatedResearchScale(scale, items, answers),
        ),
      ] as [string, number, ...(string | number | null)[]];
    })
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]));
  const valueLabelSets: Record<string, WriteValueLabel[]> = {};
  const measures = {
    nominal: ReadStatMeasure.NOMINAL,
    ordinal: ReadStatMeasure.ORDINAL,
    scale: ReadStatMeasure.SCALE,
  };
  const variables: WriteVariable[] = columns.map((column) => {
    if (column.labels)
      valueLabelSets[column.name] = Object.entries(column.labels).map(
        ([value, label]) => ({ value: Number(value), label }),
      );
    return {
      name: column.name,
      label: column.label,
      measure: measures[column.measure],
      type:
        column.kind === "text"
          ? ReadStatType.STRING
          : column.kind === "integer"
            ? ReadStatType.INT32
            : ReadStatType.DOUBLE,
      ...(column.kind === "text" ? { storageWidth: 36 } : {}),
      ...(column.labels ? { valueLabels: column.name } : {}),
    };
  });
  // ZIP and SAV both store a local calendar timestamp. A fixed date makes identical snapshots reproducible across time zones.
  const fileDate = new Date(2000, 0, 2, 12);
  const sav = writeSav({
    timestamp: fileDate.getTime() / 1000,
    fileLabel: "HELPInsights research participant waves",
    variables,
    valueLabelSets,
    rows,
  });
  // Only UUIDs, numbers and validated ASCII column names enter this CSV.
  const csv =
    [
      columns.map((c) => c.name).join(","),
      ...rows.map((row) => row.join(",")),
    ].join("\r\n") + "\r\n";
  const files: Record<string, Uint8Array> = {
    "research.sav": sav,
    "research.csv": strToU8(csv),
    "codebook.json": json({
      schemaVersion: 1,
      rowUnit: "one study participant at one wave",
      columns,
      missing: { csv: "blank", sav: "system-missing", r: "NA" },
    }),
    "import.R": strToU8(importScript(columns, config)),
  };
  const { assignmentSeed, ...spec } = config;
  const manifest = {
    schemaVersion: 1,
    format: "helpinsights-research",
    ...spec,
    waves: manifestWaves,
    assignment: {
      algorithm: assignmentAlgorithm,
      seedSha256: digest(assignmentSeed),
      armCodes: "one-based in configured order",
      message:
        "UTF-8 JSON array of algorithm, studyId, studyVersion, canonical participant UUID and counter starting at zero; uint32 big-endian rejection sampling",
    },
    scoring: {
      reverse: "max - (value - min)",
      missing:
        "Absent and null are missing. Score is missing below minAnswered. Sum uses available values without imputation or prorating; mean divides by observed count.",
    },
    writer: {
      name: "@irbisadm/statfmt",
      version: "0.1.1",
      sav: "uncompressed, fixed local file timestamp 2000-01-02 12:00:00",
    },
    rowCount: rows.length,
    participantCount: participants.size,
    rowOrder: ["participant_key", "wave"],
    checksums: Object.fromEntries(
      Object.entries(files).map(([name, bytes]) => [name, digest(bytes)]),
    ),
  };
  files["manifest.json"] = json(manifest);
  return Buffer.from(zipSync(files, { mtime: fileDate, level: 6 }));
}
