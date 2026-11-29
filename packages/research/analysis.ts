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
  measure?: "nominal" | "ordinal" | "scale";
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
  const x = object(value, [
    "code",
    "label",
    "min",
    "max",
    "valueLabels",
    "measure",
  ]);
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
  if (x.measure !== undefined) {
    if (
      x.measure !== "nominal" &&
      x.measure !== "ordinal" &&
      x.measure !== "scale"
    )
      throw new InvalidInput("Choose a valid measurement level");
    item.measure = x.measure;
  }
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
  const minAnswered = integer(
    x.minAnswered,
    1,
    members.length,
    "minimum answered",
  );
  if (x.method === "sum") {
    const fields = members.map((member) =>
      items.find((item) => item.code === member.code)!,
    );
    // Every subset meeting minAnswered is permitted. Include all favourable bounds
    // and as many of the other bounds as the minimum answer count requires.
    const upper = fields
      .map((field) => field.max)
      .sort((a, b) => b - a)
      .filter((v, index) => index < minAnswered || v > 0);
    const lower = fields
      .map((field) => field.min)
      .sort((a, b) => a - b)
      .filter((v, index) => index < minAnswered || v < 0);
    const floor = reduceScore(lower, 1);
    if (floor <= -Number.MAX_VALUE || !Number.isFinite(reduceScore(upper, 1)))
      throw new InvalidInput(
        "Scale sum exceeds the representable SPSS numeric range",
      );
  }
  return {
    code: identifier(x.code),
    label: boundedLabel(x.label, "Scale label"),
    items: members,
    method: x.method,
    minAnswered,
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
  const values: number[] = [];
  for (const member of scale.items) {
    const response = answers[member.code];
    if (response == null) continue;
    const item = items.get(member.code)!;
    values.push(member.reverse ? item.max - (response - item.min) : response);
  }
  if (values.length < scale.minAnswered) return null;
  return finite(
    reduceScore(values, scale.method === "mean" ? values.length : 1),
  );
}

function reduceScore(values: number[], divisor: number): number {
  const sum = values.reduce((total, value) => total + value, 0);
  if (Number.isFinite(sum)) return sum / divisor;
  // An intermediate sum may overflow before cancellation or division. In this
  // rare case add exact integer multiples of the smallest binary64 subnormal.
  const bits = new DataView(new ArrayBuffer(8));
  const implicitBit = 1n << 52n;
  let units = 0n;
  for (const value of values) {
    bits.setFloat64(0, Math.abs(value));
    const raw = bits.getBigUint64(0);
    const exponent = Number(raw >> 52n);
    const fraction = raw & (implicitBit - 1n);
    const magnitude =
      exponent === 0
        ? fraction
        : (implicitBit + fraction) << BigInt(exponent - 1);
    units += value < 0 ? -magnitude : magnitude;
  }
  if (units === 0n) return 0;
  const magnitude = units < 0n ? -units : units;
  const d = BigInt(divisor);
  const wholeUnits = magnitude / d;
  const shift = Math.max(0, wholeUnits.toString(2).length - 53);
  const denominator = d << BigInt(shift);
  let significand = magnitude / denominator;
  const twiceRemainder = 2n * (magnitude % denominator);
  if (
    twiceRemainder > denominator ||
    (twiceRemainder === denominator && significand % 2n === 1n)
  )
    significand += 1n;
  const rounded = Number(significand) * 2 ** (shift - 1074);
  return units < 0n ? -rounded : rounded;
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
