import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync } from "fflate";
import { parseAnswers } from "../../packages/survey-runtime/answers.ts";
import { parseDefinition } from "../../packages/survey-runtime/definition.ts";
import { createExport } from "../../packages/survey-runtime/export.ts";

const source = {
  schemaVersion: "1",
  title: "Synthetic amenities survey",
  pages: [
    {
      id: "first",
      questions: [
        {
          id: "amenities",
          code: "amenities",
          type: "multiple_choice",
          title: "Which amenities did you use?",
          required: true,
          options: [
            { code: "wifi", label: "Wi-Fi" },
            { code: "water", label: "Drinking water" },
          ],
        },
        {
          id: "feedback",
          code: "feedback",
          type: "number",
          title: "Overall satisfaction",
          required: false,
        },
      ],
    },
  ],
};

const selection = (value: unknown) => [{ questionId: "amenities", value }];

test("multiple choice stores distinct codes in the authored order", () => {
  const definition = parseDefinition(source);
  assert.deepEqual(
    parseAnswers(definition, selection(["water", "wifi"])),
    selection(["wifi", "water"]),
  );
  assert.throws(() => parseAnswers(definition, selection(["wifi", "wifi"])));
  assert.throws(() => parseAnswers(definition, selection(["unknown"])));
  assert.throws(() => parseAnswers(definition, selection("wifi")));
  assert.throws(() => parseAnswers(definition, selection([])));
  assert.throws(() => parseAnswers(definition, []));
  definition.pages[0].questions[0].required = false;
  assert.deepEqual(parseAnswers(definition, selection([])), []);
});

test("multiple choice rejects a generated variable name collision", () => {
  const definition = structuredClone(source);
  definition.pages[0].questions[1].code = "amenities__wifi";
  assert.throws(() => parseDefinition(definition), /export columns/i);
});

test("JASP encodes selections, non-selections and missing answers separately", () => {
  const input = structuredClone(source);
  input.pages[0].questions[0].required = false;
  const definition = parseDefinition(input);
  const response = (value: number) => [{ questionId: "feedback", value }];
  const snapshot = new Date("2026-11-28T12:00:00Z");
  const archive = unzipSync(
    createExport(
      {
        version_id: "synthetic-version",
        survey_id: "synthetic-survey",
        version: 2,
        definition,
        requested_at: snapshot,
        format: "jasp_csv_bundle",
        over_limit: false,
        answers: [
          parseAnswers(definition, [...selection(["wifi"]), ...response(4)]),
          parseAnswers(definition, response(3)),
        ],
      },
      snapshot,
    ),
  );
  const decode = (name: string) => new TextDecoder().decode(archive[name]);
  assert.equal(
    decode("responses.csv"),
    "amenities__wifi,amenities__water,feedback\r\n1,0,4\r\n,,3\r\n",
  );
  assert.match(
    decode("codebook.csv"),
    /amenities__wifi,amenities,.*nominal,1,.*Wi-Fi/,
  );
  assert.match(
    decode("codebook.csv"),
    /amenities__water,amenities,.*nominal,0,/,
  );
  assert.deepEqual(JSON.parse(decode("manifest.json")).columns, [
    "amenities__wifi",
    "amenities__water",
    "feedback",
  ]);
});

test("multiple choice bounds the physical width of the JASP table", () => {
  const wide = {
    ...source,
    pages: Array.from({ length: 2 }, (_, page) => ({
      id: "page_" + page,
      questions: Array.from({ length: 26 }, (_, question) => ({
        ...source.pages[0].questions[0],
        id: "choice_" + page + "_" + question,
        code: "choice_" + page + "_" + question,
        options: Array.from({ length: 20 }, (_, index) => ({
          code: "option_" + index,
          label: "Option " + index,
        })),
      })),
    })),
  };
  assert.throws(() => parseDefinition(wide), /at most 1000 export columns/i);
});
