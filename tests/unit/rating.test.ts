import assert from "node:assert/strict";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { parseAnswers } from "../../packages/survey-runtime/answers.ts";
import { parseDefinition } from "../../packages/survey-runtime/definition.ts";
import { createExport } from "../../packages/survey-runtime/export.ts";

function ratingDefinition(required: boolean) {
  return parseDefinition({
    schemaVersion: "1",
    title: "Synthetic ordinal rating",
    pages: [
      {
        id: "first",
        questions: [
          {
            id: "satisfaction",
            code: "satisfaction",
            title: "Rate your visit",
            type: "rating",
            required,
          },
        ],
      },
    ],
  });
}

function answer(value: unknown) {
  return [{ questionId: "satisfaction", value }];
}

test("rating accepts only numeric integers from one to five", () => {
  const definition = ratingDefinition(true);
  for (const value of [1, 2, 3, 4, 5]) {
    assert.deepEqual(parseAnswers(definition, answer(value)), answer(value));
  }
  for (const value of [0, 6, 2.5, "3", null]) {
    assert.throws(() => parseAnswers(definition, answer(value)), /1 to 5/);
  }
  assert.throws(() => parseAnswers(definition, []), /required/);
  assert.deepEqual(parseAnswers(ratingDefinition(false), []), []);
});

test("rating exports a numeric column with all five ordinal value labels", () => {
  const definition = ratingDefinition(false);
  const now = new Date("2026-11-28T12:00:00Z");
  const archive = unzipSync(
    createExport(
      {
        version_id: "synthetic-version",
        survey_id: "synthetic-survey",
        version: 1,
        definition,
        requested_at: now,
        format: "jasp_csv_bundle",
        over_limit: false,
        answers: [
          parseAnswers(definition, answer(1)),
          parseAnswers(definition, []),
          parseAnswers(definition, answer(5)),
        ],
      },
      now,
    ),
  );
  assert.equal(
    strFromU8(archive["responses.csv"]),
    "satisfaction\r\n1\r\n\r\n5\r\n",
  );
  const [, ...rows] = strFromU8(archive["codebook.csv"])
    .trimEnd()
    .split("\r\n");
  assert.deepEqual(
    rows.map((row) => row.split(",").slice(0, 7)),
    [1, 2, 3, 4, 5].map((value) => [
      "satisfaction",
      "satisfaction",
      "Rate your visit",
      "ordinal",
      String(value),
      String(value),
      "blank",
    ]),
  );
});
