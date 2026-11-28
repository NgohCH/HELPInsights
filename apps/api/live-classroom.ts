import {
  InvalidInput,
  label,
  object,
  type Question,
} from "../../packages/survey-runtime/definition.ts";

export function parseClassroom(
  value: unknown,
  published: Extract<Question, { type: "single_choice" }>[],
) {
  const fields =
    value === undefined
      ? { questions: [] }
      : object(value, ["privateScoring", "questions"]);
  if (
    (fields.privateScoring !== undefined &&
      typeof fields.privateScoring !== "boolean") ||
    !Array.isArray(fields.questions) ||
    fields.questions.length > published.length
  )
    throw new InvalidInput("Choose valid Classroom Learning rules");

  const privateScoring = fields.privateScoring === true;
  const byCode = new Map(
    published.map((question) => [question.code, question]),
  );
  const questions = new Map<
    string,
    { hint?: string; explanation?: string; correctOptionCode?: string }
  >();

  for (const raw of fields.questions) {
    const entry = object(raw, [
      "questionCode",
      "hint",
      "explanation",
      "correctOptionCode",
    ]);
    const question =
      typeof entry.questionCode === "string"
        ? byCode.get(entry.questionCode)
        : undefined;
    if (!question || questions.has(question.id))
      throw new InvalidInput("Choose each published question at most once");

    const correct = entry.correctOptionCode;
    if (
      (privateScoring || correct !== undefined) &&
      !question.options.some(({ code }) => code === correct)
    )
      throw new InvalidInput(
        "Choose a correct option from the published question",
      );

    questions.set(question.id, {
      ...(entry.hint !== undefined && { hint: label(entry.hint, "Hint", 500) }),
      ...(entry.explanation !== undefined && {
        explanation: label(entry.explanation, "Explanation", 500),
      }),
      ...(typeof correct === "string" && { correctOptionCode: correct }),
    });
  }

  if (privateScoring && questions.size !== published.length)
    throw new InvalidInput("Choose a correct option for each question");
  return { privateScoring, questions: Object.fromEntries(questions) };
}
