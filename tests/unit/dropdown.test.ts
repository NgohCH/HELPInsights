import assert from "node:assert/strict";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { parseAnswers } from "../../packages/survey-runtime/answers.ts";
import {
  InvalidInput,
  parseDefinition,
} from "../../packages/survey-runtime/definition.ts";
import { createExport } from "../../packages/survey-runtime/export.ts";

const options = [
  { code: "library", label: "Library" },
  { code: "garden", label: "Garden" },
];
const dropdown = {
  id: "location",
  code: "preferred_location",
  title: "Preferred location",
  type: "dropdown",
  required: true,
  options,
};

function definition(questions: unknown[] = [dropdown]) {
  return {
    schemaVersion: "1",
    title: "Synthetic Dropdown",
    pages: [{ id: "first", questions }],
  };
}

test("Dropdown accepts two to 25 distinct, stable option codes in the authored order", () => {
  assert.deepEqual(parseDefinition(definition()).pages[0].questions, [
    dropdown,
  ]);
  const upper = Array.from({ length: 25 }, (_, index) => ({
    code: "option_" + index,
    label: "Option " + (index + 1),
  }));
  const full = { ...dropdown, options: upper };
  assert.deepEqual(parseDefinition(definition([full])).pages[0].questions, [
    full,
  ]);
  for (const invalid of [
    [options[0]],
    [...upper, { code: "extra", label: "Extra" }],
    [options[0], { ...options[1], code: options[0].code }],
    [options[0], { ...options[1], code: "" }],
    undefined,
  ]) {
    assert.throws(
      () => parseDefinition(definition([{ ...dropdown, options: invalid }])),
      InvalidInput,
    );
  }
});

const answer = (value: unknown) => [{ questionId: dropdown.id, value }];

test("Dropdown accepts one exact value code and allows omission only when optional", () => {
  const required = parseDefinition(definition());
  const optional = parseDefinition(
    definition([{ ...dropdown, required: false }]),
  );
  for (const { code } of options)
    assert.deepEqual(parseAnswers(required, answer(code)), answer(code));
  for (const input of [
    "Library",
    "library ",
    "studio",
    "",
    1,
    null,
    ["library"],
    ["library", "garden"],
  ]) {
    assert.throws(() => parseAnswers(required, answer(input)), InvalidInput);
  }
  assert.throws(() => parseAnswers(required, []), InvalidInput);
  assert.deepEqual(parseAnswers(optional, []), []);
});

test("Dropdown cannot act as a conditional or title-piping source", () => {
  const later = {
    id: "note",
    code: "note",
    title: "Note",
    type: "short_text",
    required: false,
  };
  assert.doesNotThrow(() => parseDefinition(definition([dropdown, later])));
  assert.throws(
    () =>
      parseDefinition(
        definition([
          dropdown,
          {
            ...later,
            visibleWhen: { questionId: dropdown.id, optionCode: "library" },
          },
        ]),
      ),
    InvalidInput,
  );
  assert.throws(
    () =>
      parseDefinition(
        definition([dropdown, { ...later, titleAnswerSourceId: dropdown.id }]),
      ),
    InvalidInput,
  );
});

test("JASP keeps one nominal Dropdown variable and version-bound labels", () => {
  const parsed = parseDefinition(
    definition([{ ...dropdown, required: false }]),
  );
  const now = new Date("2026-11-28T12:00:00Z");
  const archive = unzipSync(
    createExport(
      {
        version_id: "synthetic-version",
        survey_id: "synthetic-survey",
        version: 1,
        definition: parsed,
        requested_at: now,
        format: "jasp_csv_bundle",
        over_limit: false,
        answers: [
          parseAnswers(parsed, answer("garden")),
          parseAnswers(parsed, []),
          parseAnswers(parsed, answer("library")),
        ],
      },
      now,
    ),
  );
  assert.equal(
    strFromU8(archive["responses.csv"]),
    "preferred_location\r\ngarden\r\n\r\nlibrary\r\n",
  );
  const [, ...rows] = strFromU8(archive["codebook.csv"])
    .trimEnd()
    .split("\r\n");
  assert.deepEqual(
    rows.map((row) => row.split(",").slice(0, 8)),
    options.map(({ code, label }) => [
      "preferred_location",
      "location",
      "Preferred location",
      "nominal",
      code,
      label,
      "blank",
      "synthetic-version",
    ]),
  );
});
