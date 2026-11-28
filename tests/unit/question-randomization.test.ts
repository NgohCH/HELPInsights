import assert from "node:assert/strict";
import test from "node:test";
import { parseDefinition } from "../../packages/survey-runtime/definition.ts";
import { randomizationDraft } from "../fixtures/question-randomization.ts";

test("draft definitions preserve optional page randomization without changing authored question order", () => {
  assert.deepEqual(parseDefinition(randomizationDraft), randomizationDraft);
  const [first, second] = randomizationDraft.pages;
  const enabled = {
    ...randomizationDraft,
    pages: [{ ...first, randomizeQuestions: true }, second],
  };
  assert.deepEqual(parseDefinition(enabled), enabled);
  assert.deepEqual(
    parseDefinition({
      ...enabled,
      pages: [{ ...first, randomizeQuestions: false }, second],
    }),
    randomizationDraft,
  );
  for (const randomizeQuestions of ["true", null, 1]) {
    assert.throws(
      () =>
        parseDefinition({
          ...enabled,
          pages: [{ ...first, randomizeQuestions }, second],
        }),
      /Question randomization must be a boolean/,
    );
  }
});
