import assert from "node:assert/strict";
import test from "node:test";
import { unzipSync } from "fflate";
import { parseAnswers } from "../../packages/survey-runtime/answers.ts";
import { parseDefinition } from "../../packages/survey-runtime/definition.ts";
import { createExport } from "../../packages/survey-runtime/export.ts";

const definition = {
  schemaVersion: "1",
  title: "Synthetic written feedback",
  pages: [
    {
      id: "first",
      questions: [
        {
          id: "notes",
          code: "notes",
          type: "long_text",
          title: "What would you change?",
          required: true,
        },
      ],
    },
  ],
};
const answers = (value: unknown) => [{ questionId: "notes", value }];

test("Long text preserves line breaks and enforces a 5,000-character bound", () => {
  const parsed = parseDefinition(definition);
  const multiline = "First line\n" + "x".repeat(4_989);
  assert.equal(multiline.length, 5_000);
  assert.deepEqual(
    parseAnswers(parsed, answers(multiline)),
    answers(multiline),
  );
  for (const invalid of [multiline + "x", "", " \n ", "note\u0000", 12, null])
    assert.throws(() => parseAnswers(parsed, answers(invalid)), /Answer/);
  assert.throws(() => parseAnswers(parsed, []), /required/);
  parsed.pages[0].questions[0].required = false;
  assert.deepEqual(parseAnswers(parsed, []), []);
});

test("Long text remains one JASP text column with formula-like content escaped", () => {
  const parsed = parseDefinition(definition);
  const accepted = parseAnswers(parsed, answers('=1+1\nSecond line, "quoted"'));
  const now = new Date("2026-11-28T12:00:00Z");
  const zip = unzipSync(
    createExport(
      {
        version_id: "synthetic-version",
        survey_id: "synthetic-survey",
        version: 1,
        definition: parsed,
        requested_at: now,
        format: "jasp_csv_bundle",
        over_limit: false,
        answers: [accepted],
      },
      now,
    ),
  );
  const decoder = new TextDecoder();
  assert.equal(
    decoder.decode(zip["responses.csv"]),
    'notes\r\n"\'=1+1\nSecond line, ""quoted"""\r\n',
  );
  assert.match(
    decoder.decode(zip["codebook.csv"]),
    /notes,notes,.*text,.*spreadsheet formula escaping/,
  );
});
