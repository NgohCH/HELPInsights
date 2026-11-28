import assert from "node:assert/strict";
import test from "node:test";
import { parseDefinition } from "../../packages/survey-runtime/definition.ts";
import { questionsForDisplay } from "../../packages/survey-runtime/survey-structure.ts";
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

test("shuffling moves only independent items without mutating the published definition", () => {
  const survey = parseDefinition(randomizationDraft);
  const authored = survey.pages[0];
  const randomized = { ...authored, randomizeQuestions: true };
  const original = authored.questions.map(({ id }) => id);
  const ids = (page: typeof authored, next: () => number) =>
    questionsForDisplay(page, next).map(({ id }) => id);

  const [introduction, controller, followUp, suggestion] = randomized.questions;
  const visibilityOnly = { ...followUp, titleAnswerSourceId: undefined };
  const pipingOnly = { ...followUp, visibleWhen: undefined };
  for (const dependency of [followUp, visibilityOnly, pipingOnly]) {
    const page = {
      ...randomized,
      questions: [introduction, controller, dependency, suggestion],
    };
    assert.deepEqual(
      ids(page, () => 0),
      ["suggestion", "rating", "details", "sentence"],
    );
  }
  assert.deepEqual(
    ids(randomized, () => 0.99),
    original,
  );
  assert.deepEqual(
    authored.questions.map(({ id }) => id),
    original,
  );
  assert.equal(
    questionsForDisplay(authored, () =>
      assert.fail("Disabled pages never shuffle"),
    ),
    authored.questions,
  );
});
