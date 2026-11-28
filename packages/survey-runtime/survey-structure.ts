import {
  InvalidInput,
  parseDefinition,
  type Option,
  type Question,
  type SurveyDefinition,
  type SurveyPage,
} from "./definition.ts";

export function questionsForDisplay(
  page: SurveyPage,
  random = Math.random,
): Question[] {
  if (!page.randomizeQuestions) return page.questions;

  const pageIds = new Set(page.questions.map(({ id }) => id));
  const fixed = new Set<string>();
  for (const question of page.questions) {
    for (const source of [
      question.visibleWhen?.questionId,
      question.titleAnswerSourceId,
    ]) {
      if (source && pageIds.has(source)) {
        fixed.add(source);
        fixed.add(question.id);
      }
    }
  }

  const independent = page.questions.filter(({ id }) => !fixed.has(id));
  if (independent.length < 2) return page.questions;
  for (let index = independent.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [independent[index], independent[other]] = [
      independent[other],
      independent[index],
    ];
  }
  let index = 0;
  return page.questions.map((question) =>
    fixed.has(question.id) ? question : independent[index++],
  );
}

export type SurveyStructureChange =
  | { kind: "add-page"; pageId: string }
  | { kind: "remove-page"; pageId: string }
  | { kind: "move-page"; pageId: string; toIndex: number }
  | { kind: "add-question"; pageId: string; question: Question }
  | { kind: "remove-question"; pageId: string; questionId: string }
  | {
      kind: "update-choice-options";
      pageId: string;
      questionId: string;
      options: Option[];
      required: boolean;
    }
  | {
      kind: "update-matrix-rows";
      pageId: string;
      questionId: string;
      rows: Option[];
    }
  | {
      kind: "move-question";
      pageId: string;
      questionId: string;
      toPageId: string;
      toIndex: number;
    };

export type EditableChoiceQuestion = Extract<
  Question,
  {
    type: "multiple_choice" | "ranking" | "matrix" | "dropdown";
  }
>;

export function hasEditableChoiceOptions(
  question: Question | undefined,
): question is EditableChoiceQuestion {
  return (
    question?.type === "multiple_choice" ||
    question?.type === "ranking" ||
    question?.type === "dropdown" ||
    question?.type === "matrix"
  );
}

function findPage(pages: SurveyDefinition["pages"], id: string): number {
  const index = pages.findIndex((page) => page.id === id);
  if (index === -1)
    throw new InvalidInput("This page is no longer in the draft.");
  return index;
}

function insert<T>(items: T[], index: number, item: T): T[] {
  if (!Number.isInteger(index) || index < 0 || index > items.length) {
    throw new InvalidInput("Choose a position within the destination.");
  }
  return [...items.slice(0, index), item, ...items.slice(index)];
}

export function editSurveyStructure(
  draft: SurveyDefinition,
  change: SurveyStructureChange,
): SurveyDefinition {
  if (change.kind === "add-page") {
    return parseDefinition({
      ...draft,
      pages: [...draft.pages, { id: change.pageId, questions: [] }],
    });
  }

  let pages = [...draft.pages];
  const pageIndex = findPage(pages, change.pageId);
  const page = pages[pageIndex];
  switch (change.kind) {
    case "remove-page": {
      if (pages.length === 1)
        throw new InvalidInput("The draft must keep at least one page.");
      pages.splice(pageIndex, 1);
      break;
    }
    case "move-page": {
      pages.splice(pageIndex, 1);
      pages = insert(pages, change.toIndex, page);
      break;
    }
    case "add-question": {
      pages[pageIndex] = {
        ...page,
        questions: [...page.questions, change.question],
      };
      break;
    }
    case "update-choice-options": {
      const edited = page.questions.find(({ id }) => id === change.questionId);
      if (!hasEditableChoiceOptions(edited))
        throw new InvalidInput(
          "This question no longer has editable options on the selected page.",
        );
      pages[pageIndex] = {
        ...page,
        questions: page.questions.map((question) =>
          question.id === edited.id
            ? { ...edited, options: change.options, required: change.required }
            : question,
        ),
      };
      break;
    }
    case "update-matrix-rows": {
      const edited = page.questions.find(({ id }) => id === change.questionId);
      if (edited?.type !== "matrix")
        throw new InvalidInput(
          "This Matrix is no longer on the selected page.",
        );
      pages[pageIndex] = {
        ...page,
        questions: page.questions.map((question) =>
          question.id === edited.id
            ? { ...edited, rows: change.rows }
            : question,
        ),
      };
      break;
    }
    case "remove-question":
    case "move-question": {
      const question = page.questions.find(
        ({ id }) => id === change.questionId,
      );
      if (!question)
        throw new InvalidInput(
          "This question is no longer on the selected page.",
        );
      pages[pageIndex] = {
        ...page,
        questions: page.questions.filter(({ id }) => id !== question.id),
      };
      if (change.kind === "move-question") {
        const targetIndex = findPage(pages, change.toPageId);
        const target = pages[targetIndex];
        pages[targetIndex] = {
          ...target,
          questions: insert(target.questions, change.toIndex, question),
        };
      }
      break;
    }
  }

  return parseDefinition({ ...draft, pages });
}
