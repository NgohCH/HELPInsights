import assert from "node:assert/strict";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { parseAnswers } from "../../packages/survey-runtime/answers.ts";
import {
  InvalidInput,
  parseDefinition,
} from "../../packages/survey-runtime/definition.ts";
import { createExport } from "../../packages/survey-runtime/export.ts";

function dateDefinition(required: boolean) {
  return parseDefinition({
    schemaVersion: "1",
    title: "Synthetic visit date",
    pages: [
      {
        id: "first",
        questions: [
          {
            id: "visit",
            code: "visit_date",
            title: "Visit date",
            type: "date",
            required,
          },
        ],
      },
    ],
  });
}

const answer = (value: unknown) => [{ questionId: "visit", value }];

test("Date answers preserve canonical Gregorian calendar dates across leap-year boundaries", () => {
  const definition = dateDefinition(true);
  assert.equal(definition.pages[0].questions[0].type, "date");
  for (const value of [
    "0001-01-01",
    "0096-02-29",
    "1500-02-28",
    "1582-10-10",
    "1600-02-29",
    "1900-02-28",
    "2000-02-29",
    "2024-02-29",
    "9999-12-31",
  ]) {
    assert.deepEqual(parseAnswers(definition, answer(value)), answer(value));
  }
  for (const value of [
    "0000-01-01",
    "10000-01-01",
    "0099-02-29",
    "1700-02-29",
    "1900-02-29",
    "2100-02-29",
    "2023-02-29",
    "2024-04-31",
    "2024-00-01",
    "2024-13-01",
    "2024-01-00",
    "2024-01-32",
    "2024-2-09",
    "2024-02-9",
    "2024/02/09",
    " 2024-02-09",
    "2024-02-09\n",
    "2024-02-09T00:00:00Z",
    "2024-02-09+14:00",
    "２０２４-０２-０９",
    20240209,
    null,
    ["2024-02-09"],
  ]) {
    assert.throws(
      () => parseAnswers(definition, answer(value)),
      InvalidInput,
      JSON.stringify(value),
    );
  }
});

test("a Date answer can be absent only when optional", () => {
  const required = dateDefinition(true);
  const optional = dateDefinition(false);
  assert.throws(() => parseAnswers(required, []), InvalidInput);
  assert.throws(() => parseAnswers(required, answer("")), InvalidInput);
  assert.deepEqual(parseAnswers(optional, []), []);
});

test("JASP receives one ISO Date text column and a versioned codebook", () => {
  const definition = dateDefinition(false);
  const now = new Date("2026-11-28T12:00:00Z");
  const dateAnswers = ["0001-01-01", "2000-02-29", "9999-12-31"].map((value) =>
    parseAnswers(definition, answer(value)),
  );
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
        answers: [...dateAnswers, []],
      },
      now,
    ),
  );
  assert.equal(
    strFromU8(archive["responses.csv"]),
    "visit_date\r\n0001-01-01\r\n2000-02-29\r\n9999-12-31\r\n\r\n",
  );
  const [, ...rows] = strFromU8(archive["codebook.csv"])
    .trimEnd()
    .split("\r\n");
  assert.equal(rows.length, 1);
  assert.match(
    rows[0],
    /^visit_date,visit,Visit date,text,,,blank,synthetic-version,/,
  );
  assert.match(rows[0], /ISO|YYYY-MM-DD/i);
});
