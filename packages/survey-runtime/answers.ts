import {
  InvalidInput,
  isQuestionVisible,
  label,
  object,
  ratingValues,
  type SurveyDefinition,
} from "./definition.ts";

export type Answer = {
  questionId: string;
  value: string | number | string[] | Record<string, string>;
};

export const textAnswerLength = { short_text: 500, long_text: 5_000 } as const;

export const calendarDateBounds = {
  min: "0001-01-01",
  max: "9999-12-31",
} as const;

function parseCalendarDate(value: unknown): string {
  const invalid = "Enter a valid date from 0001-01-01 through 9999-12-31";
  if (
    typeof value !== "string" ||
    value.length !== 10 ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) ||
    value < calendarDateBounds.min ||
    value > calendarDateBounds.max
  )
    throw new InvalidInput(invalid);

  const [year, month, day] = value.split("-").map(Number);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthLengths = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const maxDay = month === 2 && leapYear ? 29 : monthLengths[month - 1];
  if (maxDay === undefined || day < 1 || day > maxDay)
    throw new InvalidInput(invalid);

  return value;
}

export function parseAnswers(
  definition: SurveyDefinition,
  value: unknown,
): Answer[] {
  const questions = definition.pages.flatMap((page) => page.questions);
  if (!Array.isArray(value) || value.length > questions.length)
    throw new InvalidInput("Invalid answer array");
  const byId = new Map<string, unknown>();
  for (const input of value) {
    const entry = object(input, ["questionId", "value"]);
    if (typeof entry.questionId !== "string" || byId.has(entry.questionId)) {
      throw new InvalidInput("Question IDs must be unique");
    }
    if (!questions.some((question) => question.id === entry.questionId)) {
      throw new InvalidInput("An answer references an unknown question");
    }
    byId.set(entry.questionId, entry.value);
  }

  const answers: Answer[] = [];
  for (const question of questions) {
    if (!isQuestionVisible(question, byId)) {
      if (byId.has(question.id))
        throw new InvalidInput("An answer references a hidden question");
      continue;
    }
    if (!byId.has(question.id)) {
      if (question.required)
        throw new InvalidInput("Answer every required question");
      continue;
    }
    const input = byId.get(question.id);
    switch (question.type) {
      case "single_choice":
      case "dropdown":
        if (
          typeof input !== "string" ||
          !question.options.some((option) => option.code === input)
        ) {
          throw new InvalidInput("Select a listed answer");
        }
        answers.push({ questionId: question.id, value: input });
        break;
      case "multiple_choice": {
        if (!Array.isArray(input) || input.length > question.options.length)
          throw new InvalidInput("Select one or more listed answers");
        const selected = new Set(input);
        const ordered = question.options
          .map((option) => option.code)
          .filter((code) => selected.has(code));
        if (
          ordered.length !== input.length ||
          (ordered.length === 0 && question.required)
        )
          throw new InvalidInput("Select distinct listed answers");
        if (ordered.length)
          answers.push({ questionId: question.id, value: ordered });
        break;
      }
      case "ranking": {
        if (Array.isArray(input) && input.length === 0 && !question.required)
          break;
        const allowed = new Set(question.options.map(({ code }) => code));
        if (
          !Array.isArray(input) ||
          input.length !== allowed.size ||
          new Set(input).size !== allowed.size ||
          !input.every((code) => typeof code === "string" && allowed.has(code))
        )
          throw new InvalidInput("Rank every option exactly once");
        answers.push({ questionId: question.id, value: [...input] });
        break;
      }
      case "matrix": {
        const rowCodes = question.rows.map(({ code }) => code);
        const selected = object(input, rowCodes);
        if (!question.required && Object.keys(selected).length === 0) break;
        const allowed = new Set(question.options.map(({ code }) => code));
        const entries = rowCodes.map((code) => {
          const option = selected[code];
          if (
            !Object.hasOwn(selected, code) ||
            typeof option !== "string" ||
            !allowed.has(option)
          )
            throw new InvalidInput(
              "Choose one listed answer for every matrix row",
            );
          return [code, option] as const;
        });
        answers.push({
          questionId: question.id,
          value: Object.fromEntries(entries),
        });
        break;
      }
      case "short_text":
      case "long_text":
        answers.push({
          questionId: question.id,
          value: label(input, "Answer", textAnswerLength[question.type]),
        });
        break;
      case "date":
        answers.push({
          questionId: question.id,
          value: parseCalendarDate(input),
        });
        break;
      case "rating":
        if (
          typeof input !== "number" ||
          !ratingValues.some((value) => value === input)
        )
          throw new InvalidInput("Select a whole number from 1 to 5");
        answers.push({ questionId: question.id, value: input });
        break;
      case "nps":
        if (
          typeof input !== "number" ||
          !Number.isInteger(input) ||
          input < 0 ||
          input > 10
        )
          throw new InvalidInput("Select a whole number from 0 to 10");
        answers.push({ questionId: question.id, value: input });
        break;
      case "number":
        if (typeof input !== "number" || !Number.isFinite(input))
          throw new InvalidInput("Enter a finite number");
        answers.push({ questionId: question.id, value: input });
        break;
    }
  }
  return answers;
}
