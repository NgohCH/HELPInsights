import { createHmac } from "node:crypto";
import {
  InvalidInput,
  label,
  object,
  uuid,
} from "../survey-runtime/definition.ts";

export type ResearchItem = {
  code: string;
  label: string;
  min: number;
  max: number;
  valueLabels?: Record<string, string>;
};
export type ResearchScale = {
  code: string;
  label: string;
  items: { code: string; reverse: boolean }[];
  method: "sum" | "mean";
  minAnswered: number;
};
export type ResearchAnalysisConfig = {
  studyId: string;
  studyVersion: number;
  instrumentVersion: string;
  scoringVersion: string;
  assignmentSeed: string;
  arms: string[];
  waves: { wave: number; label: string; surveyVersionId: string }[];
  items: ResearchItem[];
  scales: ResearchScale[];
};
export type ResearchWaveRow = {
  participantKey: string;
  wave: number;
  answers: Record<string, number | null>;
};

export const researchContextColumns = [
  "participant_key",
  "wave",
  "survey_version_id",
  "arm",
] as const;
const protectedNames = new Set([
  ...researchContextColumns,
  "arm_label",
  "all",
  "and",
  "by",
  "eq",
  "ge",
  "gt",
  "le",
  "lt",
  "ne",
  "not",
  "or",
  "to",
  "with",
  "constructor",
  "prototype",
]);
function identifier(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^[a-z][a-z0-9_]{0,63}$/.test(value) ||
    protectedNames.has(value)
  )
    throw new InvalidInput("Invalid or reserved research variable name");
  return value;
}
function requireDistinctSavAliases(codes: string[]) {
  // The SAV writer uses uppercase eight-byte names and a positional fallback for prefix collisions.
  const seen = new Set<string>();
  for (const [index, code] of codes.entries()) {
    const prefix = code.slice(0, 8).toUpperCase();
    const alias = seen.has(prefix) ? `V${index + 1}_A` : prefix;
    if (seen.has(alias)) {
      throw new InvalidInput(
        "Research variable " + code + " conflicts with an SPSS dictionary name",
      );
    }
    seen.add(alias);
  }
}
function entries(
  value: unknown,
  min: number,
  max: number,
  field: string,
): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max)
    throw new InvalidInput("Invalid number of " + field);
  return value;
}
function integer(value: unknown, min: number, max: number, field: string) {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    throw new InvalidInput("Invalid " + field);
  return value;
}
function unique(values: (string | number)[], field: string) {
  if (new Set(values).size !== values.length)
    throw new InvalidInput("Duplicate " + field);
}
function boundedLabel(value: unknown, field: string, max = 120) {
  const text = label(value, field, max);
  if (/[\u0000-\u001f\u007f]/.test(text) || Buffer.byteLength(text) > max)
    throw new InvalidInput("Invalid " + field);
  return text;
}
function finite(value: unknown) {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value === -Number.MAX_VALUE
  )
    throw new InvalidInput("Expected a finite research value");
  return value;
}
function itemConfig(value: unknown): ResearchItem {
  const x = object(value, ["code", "label", "min", "max", "valueLabels"]);
  const min = finite(x.min),
    max = finite(x.max);
  if (min >= max || !Number.isFinite(max - min))
    throw new InvalidInput("Invalid research item bounds");
  const item: ResearchItem = {
    code: identifier(x.code),
    label: boundedLabel(x.label, "Item label"),
    min,
    max,
  };
  if (x.valueLabels !== undefined) {
    if (
      !x.valueLabels ||
      typeof x.valueLabels !== "object" ||
      Array.isArray(x.valueLabels)
    )
      throw new InvalidInput("Invalid research value labels");
    const pairs = Object.entries(x.valueLabels);
    if (!pairs.length || pairs.length > 128)
      throw new InvalidInput("Invalid research value label count");
    item.valueLabels = Object.fromEntries(
      pairs
        .map(([key, text]) => {
          const v = finite(Number(key));
          if (String(v) !== key || v < min || v > max)
            throw new InvalidInput("Value label outside item bounds");
          return [key, boundedLabel(text, "Value label")];
        })
        .sort((a, b) => Number(a[0]) - Number(b[0])),
    );
  }
  return item;
}
function scaleConfig(value: unknown, items: ResearchItem[]): ResearchScale {
  const x = object(value, ["code", "label", "items", "method", "minAnswered"]);
  const members = entries(x.items, 2, items.length, "scale items").map(
    (member) => {
      const y = object(member, ["code", "reverse"]);
      const code = identifier(y.code);
      if (
        !items.some((item) => item.code === code) ||
        typeof y.reverse !== "boolean"
      )
        throw new InvalidInput("Invalid research scale item");
      return { code, reverse: y.reverse };
    },
  );
  unique(
    members.map((member) => member.code),
    "scale item",
  );
  if (x.method !== "sum" && x.method !== "mean")
    throw new InvalidInput("Invalid scale scoring method");
  return {
    code: identifier(x.code),
    label: boundedLabel(x.label, "Scale label"),
    items: members,
    method: x.method,
    minAnswered: integer(x.minAnswered, 1, members.length, "minimum answered"),
  };
}

export type ResearchDesign = Pick<
  ResearchAnalysisConfig,
  "assignmentSeed" | "arms" | "waves" | "items" | "scales"
>;
export function validateResearchConfig(value: unknown): ResearchAnalysisConfig {
  const {
    studyId,
    studyVersion,
    instrumentVersion,
    scoringVersion,
    ...design
  } = object(value, [
    "studyId",
    "studyVersion",
    "instrumentVersion",
    "scoringVersion",
    "assignmentSeed",
    "arms",
    "waves",
    "items",
    "scales",
  ]);
  return {
    studyId: uuid(studyId, "Study"),
    studyVersion: integer(studyVersion, 1, 2147483647, "study version"),
    instrumentVersion: boundedLabel(instrumentVersion, "Instrument version"),
    scoringVersion: boundedLabel(scoringVersion, "Scoring version"),
    ...validateResearchDesign(design),
  };
}
export function validateResearchDesign(value: unknown): ResearchDesign {
  const x = object(value, [
    "assignmentSeed",
    "arms",
    "waves",
    "items",
    "scales",
  ]);
  const arms = entries(x.arms, 2, 32, "study arms").map((arm) =>
    boundedLabel(arm, "Arm label"),
  );
  unique(arms, "arm label");
  const waves = entries(x.waves, 1, 100, "study waves")
    .map((value) => {
      const w = object(value, ["wave", "label", "surveyVersionId"]);
      return {
        wave: integer(w.wave, 1, 2147483647, "wave number"),
        label: boundedLabel(w.label, "Wave label"),
        surveyVersionId: uuid(w.surveyVersionId, "Survey version"),
      };
    })
    .sort((a, b) => a.wave - b.wave);
  unique(
    waves.map((w) => w.wave),
    "wave number",
  );
  const items = entries(x.items, 1, 128, "instrument items").map(itemConfig);
  const scales = entries(x.scales, 0, 64, "research scales").map((sc) =>
    scaleConfig(sc, items),
  );
  const codes = [...items, ...scales].map((field) => field.code);
  unique(codes, "variable name");
  requireDistinctSavAliases([...researchContextColumns, ...codes]);
  return {
    assignmentSeed: boundedLabel(x.assignmentSeed, "Assignment seed", 256),
    arms,
    waves,
    items,
    scales,
  };
}

export function validateResearchWaveAnswers(
  config: Pick<ResearchAnalysisConfig, "items">,
  value: unknown,
): Record<string, number | null> {
  const raw = object(
    value,
    config.items.map((i) => i.code),
  );
  const result: Record<string, number | null> = {};
  for (const item of config.items) {
    if (!Object.hasOwn(raw, item.code)) continue;
    const v = raw[item.code];
    if (v === null) {
      result[item.code] = null;
      continue;
    }
    const numeric = finite(v);
    if (numeric < item.min || numeric > item.max)
      throw new InvalidInput("Answer outside bounds for " + item.code);
    result[item.code] = numeric;
  }
  return result;
}
export function scoreResearchScale(
  scale: ResearchScale,
  items: ResearchItem[],
  answers: Record<string, number | null>,
): number | null {
  const checked = scaleConfig(scale, items);
  const raw = validateResearchWaveAnswers({ items }, answers);
  return scoreValidatedResearchScale(
    checked,
    new Map(items.map((i) => [i.code, i])),
    raw,
  );
}
export function scoreValidatedResearchScale(
  scale: ResearchScale,
  items: ReadonlyMap<string, ResearchItem>,
  answers: Record<string, number | null>,
): number | null {
  let total = 0,
    count = 0;
  for (const member of scale.items) {
    const response = answers[member.code];
    if (response == null) continue;
    const item = items.get(member.code)!;
    total += member.reverse ? item.max - (response - item.min) : response;
    count++;
  }
  if (count < scale.minAnswered) return null;
  return finite(scale.method === "sum" ? total : total / count);
}

export const assignmentAlgorithm = "hmac-sha256-uint32-rejection-v1";
export function assignResearchArm(
  config: Pick<
    ResearchAnalysisConfig,
    "studyId" | "studyVersion" | "assignmentSeed" | "arms"
  >,
  participantKey: string,
): string {
  const key = uuid(participantKey, "Study participant");
  const studyId = uuid(config.studyId, "Study");
  const count = config.arms.length;
  if (count < 2 || count > 32)
    throw new InvalidInput("Invalid number of study arms");
  const bound = 0x100000000 - (0x100000000 % count);
  for (let counter = 0; ; counter++) {
    const message = JSON.stringify([
      assignmentAlgorithm,
      studyId,
      config.studyVersion,
      key,
      counter,
    ]);
    const sample = createHmac("sha256", config.assignmentSeed)
      .update(message)
      .digest()
      .readUInt32BE();
    if (sample < bound) return config.arms[sample % count];
  }
}
