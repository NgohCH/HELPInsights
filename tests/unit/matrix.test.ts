import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { parseAnswers } from "../../packages/survey-runtime/answers.ts";
import { parseDefinition } from "../../packages/survey-runtime/definition.ts";
import { createExport } from "../../packages/survey-runtime/export.ts";

const rows = [
  { code: "room", label: "Workshop room" },
  { code: "help", label: "Help desk" },
];
const options = [
  { code: "good", label: "Good" },
  { code: "fair", label: "Fair" },
];
const question = (required: boolean) => ({
  id: "matrix_q",
  code: "experience",
  title: "Rate the facilities",
  type: "matrix",
  required,
  rows,
  options,
});

function input(...questions: unknown[]) {
  return {
    schemaVersion: "1",
    title: "Synthetic facilities review",
    pages: [{ id: "first", questions }],
  };
}

const answer = (value: unknown) => [{ questionId: "matrix_q", value }];
const dimension = (size: number) =>
  Array.from({ length: size }, (_, index) => ({
    code: "item_" + index,
    label: "Item " + index,
  }));

test("matrix validates both bounded dimensions and their stable codes", () => {
  for (const size of [2, 8]) {
    const authored = {
      ...question(true),
      rows: dimension(size),
      options: dimension(size),
    };
    assert.deepEqual(parseDefinition(input(authored)).pages[0].questions, [
      authored,
    ]);
  }
  for (const invalid of [
    dimension(1),
    dimension(9),
    [rows[0], rows[0]],
    [{ code: "Bad character", label: "Invalid" }, rows[1]],
  ]) {
    assert.throws(() =>
      parseDefinition(input({ ...question(true), rows: invalid })),
    );
    assert.throws(() =>
      parseDefinition(input({ ...question(true), options: invalid })),
    );
  }
});

test("matrix accepts exactly one listed option for each row and omits an optional blank", () => {
  const required = parseDefinition(input(question(true)));
  const optional = parseDefinition(input(question(false)));
  const accepted = parseAnswers(
    required,
    answer({ help: "fair", room: "good" }),
  );
  assert.deepEqual(accepted, answer({ room: "good", help: "fair" }));
  assert.ok(
    typeof accepted[0].value === "object" && accepted[0].value !== null,
  );
  assert.deepEqual(Object.keys(accepted[0].value), ["room", "help"]);
  assert.deepEqual(
    parseAnswers(required, answer({ room: "good", help: "good" })),
    answer({ room: "good", help: "good" }),
  );
  for (const invalid of [
    { room: "good" },
    { room: "good", unknown: "fair" },
    { room: "good", help: "fair", extra: "fair" },
    { room: "good", help: "unknown" },
    { room: "good", help: ["fair"] },
    { room: "good", help: 1 },
    ["good", "fair"],
    "good",
    null,
  ]) {
    assert.throws(() => parseAnswers(required, answer(invalid)));
    assert.throws(() => parseAnswers(optional, answer(invalid)));
  }
  assert.throws(() => parseAnswers(required, answer({})));
  assert.throws(() => parseAnswers(required, []), /required/);
  assert.deepEqual(parseAnswers(optional, []), []);
  assert.deepEqual(parseAnswers(optional, answer({})), []);
});

test("matrix can depend on a single choice, and its hidden value is never collected", () => {
  const controller = {
    id: "toggle",
    code: "toggle",
    title: "Show details?",
    type: "single_choice",
    required: false,
    options,
  };
  const matrix = {
    ...question(true),
    visibleWhen: { questionId: controller.id, optionCode: "good" },
  };
  const definition = parseDefinition(input(controller, matrix));
  assert.deepEqual(parseAnswers(definition, []), []);
  assert.throws(
    () => parseAnswers(definition, answer({ room: "good", help: "fair" })),
    /hidden/,
  );
  assert.throws(
    () =>
      parseAnswers(definition, [{ questionId: controller.id, value: "good" }]),
    /required/,
  );
});

test("matrix generated columns consume the same variable name and physical width limits", () => {
  const otherQuestion = {
    id: "separate",
    code: "experience__room",
    title: "Separate variable",
    type: "number",
    required: false,
  };
  assert.throws(
    () => parseDefinition(input(question(false), otherQuestion)),
    /export columns/i,
  );
  assert.throws(
    () => parseDefinition(input({ ...question(false), code: "a".repeat(61) })),
    /export columns must contain at most 64/i,
  );
  const pages = Array.from({ length: 3 }, (_, page) => ({
    id: "page_" + page,
    questions: Array.from({ length: 42 }, (_, index) => ({
      ...question(false),
      id: `question_${page}_${index}`,
      code: `variable_${page}_${index}`,
      rows: dimension(8),
    })),
  }));
  assert.throws(
    () => parseDefinition({ ...input(), pages }),
    /at most 1000 export columns/i,
  );
});

test("JASP uses a stable nominal variable per row and keeps optional blanks empty", () => {
  const definition = parseDefinition(input(question(false)));
  const at = new Date("2026-11-28T12:00:00Z");
  const archive = unzipSync(
    createExport(
      {
        version_id: "synthetic-matrix-version",
        survey_id: "synthetic-survey",
        version: 2,
        definition,
        requested_at: at,
        format: "jasp_csv_bundle",
        over_limit: false,
        answers: [
          parseAnswers(definition, answer({ help: "fair", room: "good" })),
          parseAnswers(definition, []),
        ],
      },
      at,
    ),
  );
  const columns = ["experience__room", "experience__help"];
  assert.equal(
    strFromU8(archive["responses.csv"]),
    "experience__room,experience__help\r\ngood,fair\r\n,\r\n",
  );
  assert.deepEqual(
    JSON.parse(strFromU8(archive["manifest.json"])).columns,
    columns,
  );
  const data = strFromU8(archive["codebook.csv"])
    .trimEnd()
    .split("\r\n")
    .slice(1);
  assert.deepEqual(
    data.map((line) => line.split(",").slice(0, 9)),
    rows.flatMap((row) =>
      options.map((option) => [
        `experience__${row.code}`,
        "matrix_q",
        `Rate the facilities — ${row.label}`,
        "nominal",
        option.code,
        option.label,
        "blank",
        "synthetic-matrix-version",
        "2",
      ]),
    ),
  );
});
