import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { parseAnswers } from "../../packages/survey-runtime/answers.ts";
import { parseDefinition } from "../../packages/survey-runtime/definition.ts";
import { createExport } from "../../packages/survey-runtime/export.ts";

const options = [
  { code: "gym", label: "Gym" },
  { code: "library", label: "Library" },
  { code: "cafe", label: "Café" },
];

function input(required: boolean, choices = options) {
  return {
    schemaVersion: "1",
    title: "Synthetic facility priorities",
    pages: [
      {
        id: "first",
        questions: [
          {
            id: "priority",
            code: "facility",
            type: "ranking",
            title: "Rank the facilities",
            required,
            options: choices,
          },
        ],
      },
    ],
  };
}

const answer = (value: unknown) => [{ questionId: "priority", value }];

test("ranking accepts two to ten unique stable option codes", () => {
  const larger = Array.from({ length: 10 }, (_, index) => ({
    code: "choice_" + index,
    label: "Choice " + index,
  }));
  for (const choices of [options.slice(0, 2), options, larger]) {
    const definition = parseDefinition(input(true, choices));
    assert.deepEqual(
      definition.pages[0].questions,
      input(true, choices).pages[0].questions,
    );
  }
  for (const choices of [
    options.slice(0, 1),
    [...larger, { code: "extra", label: "Extra" }],
    [options[0], { ...options[0], label: "Duplicate code" }],
  ]) {
    assert.throws(() => parseDefinition(input(true, choices)));
  }
});

test("ranking accepts only a complete explicit permutation and preserves respondent order", () => {
  const required = parseDefinition(input(true));
  const first = ["cafe", "gym", "library"];
  const second = ["library", "gym", "cafe"];
  assert.deepEqual(parseAnswers(required, answer(first)), answer(first));
  assert.deepEqual(parseAnswers(required, answer(second)), answer(second));

  for (const invalid of [
    [],
    ["cafe", "gym"],
    ["cafe", "cafe", "gym"],
    ["cafe", "gym", "new"],
    ["cafe", "gym", "library", "new"],
    [1, 2, 3],
    "cafe,gym,library",
  ]) {
    assert.throws(() => parseAnswers(required, answer(invalid)));
  }
  assert.throws(() => parseAnswers(required, []), /required/);

  const optional = parseDefinition(input(false));
  assert.deepEqual(parseAnswers(optional, []), []);
  assert.deepEqual(parseAnswers(optional, answer([])), []);
  assert.throws(() => parseAnswers(optional, answer(["gym"])));
});

test("ranking refuses a column collision with another question's stable variable", () => {
  const source = input(false);
  const conflicting = {
    ...source,
    pages: [
      {
        ...source.pages[0],
        questions: [
          ...source.pages[0].questions,
          {
            id: "n",
            code: "facility__rank_1",
            title: "A separate number",
            type: "number",
            required: false,
          },
        ],
      },
    ],
  };
  assert.throws(() => parseDefinition(conflicting), /export columns/i);
});

test("JASP stores rank positions as published option codes and leaves optional blanks empty", () => {
  const definition = parseDefinition(input(false));
  const now = new Date("2026-11-28T12:00:00Z");
  const archive = unzipSync(
    createExport(
      {
        version_id: "synthetic-ranking-version",
        survey_id: "synthetic-ranking-survey",
        version: 2,
        definition,
        requested_at: now,
        format: "jasp_csv_bundle",
        over_limit: false,
        answers: [
          parseAnswers(definition, answer(["cafe", "gym", "library"])),
          parseAnswers(definition, []),
          parseAnswers(definition, answer(["library", "gym", "cafe"])),
        ],
      },
      now,
    ),
  );
  const columns = ["facility__rank_1", "facility__rank_2", "facility__rank_3"];
  assert.equal(
    strFromU8(archive["responses.csv"]),
    "facility__rank_1,facility__rank_2,facility__rank_3\r\ncafe,gym,library\r\n,,\r\nlibrary,gym,cafe\r\n",
  );
  const book = strFromU8(archive["codebook.csv"]);
  for (const column of columns) {
    for (const { code, label } of options) {
      assert.ok(
        book.includes(
          `${column},priority,Rank the facilities,nominal,${code},${label},blank,synthetic-ranking-version,2,`,
        ),
      );
    }
  }
  assert.deepEqual(
    JSON.parse(strFromU8(archive["manifest.json"])).columns,
    columns,
  );
});

test("ranking positions count towards the existing export width and variable-name bounds", () => {
  const ten = Array.from({ length: 10 }, (_, index) => ({
    code: "choice_" + index,
    label: "Choice " + index,
  }));
  const source = input(false, ten);
  const question = source.pages[0].questions[0];
  const longVariable = {
    ...source,
    pages: [
      {
        id: "first",
        questions: [{ ...question, code: "r".repeat(56) }],
      },
    ],
  };
  assert.throws(() => parseDefinition(longVariable), /at most 64 characters/i);
  const wide = {
    ...source,
    pages: Array.from({ length: 3 }, (_, page) => ({
      id: "page_" + page,
      questions: Array.from({ length: 34 }, (_, index) => ({
        ...question,
        id: "ranking_" + page + "_" + index,
        code: "ranking_" + page + "_" + index,
      })),
    })),
  };
  assert.throws(() => parseDefinition(wide), /at most 1000 export columns/i);
});
