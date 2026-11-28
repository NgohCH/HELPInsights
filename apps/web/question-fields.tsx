import {
  textAnswerLength,
  type Answer,
} from "../../packages/survey-runtime/answers.ts";
import { useState } from "react";
import {
  isQuestionVisible,
  renderQuestionTitle,
  type SurveyDefinition,
} from "../../packages/survey-runtime/definition.ts";

export function readAnswers(
  form: FormData,
  definition: SurveyDefinition,
): Answer[] {
  return definition.pages
    .flatMap(({ questions }) => questions)
    .flatMap<Answer>((question) => {
      if (question.type === "multiple_choice") {
        const selected = form
          .getAll(question.id)
          .filter((value) => typeof value === "string");
        return selected.length
          ? [{ questionId: question.id, value: selected }]
          : [];
      }
      const raw = form.get(question.id);
      if (typeof raw !== "string" || !raw.trim()) return [];
      return [
        {
          questionId: question.id,
          value:
            question.type === "number" || question.type === "nps"
              ? Number(raw)
              : raw,
        },
      ];
    });
}

export function QuestionFields({
  definition,
  pageHeading: PageHeading = "h2",
}: {
  definition: SurveyDefinition;
  pageHeading?: "h2" | "h3";
}) {
  const [choices, setChoices] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );
  const questionsById = new Map(
    definition.pages.flatMap(({ questions }) =>
      questions.map((question) => [question.id, question] as const),
    ),
  );
  return definition.pages.map((page) => {
    const visibleQuestions = page.questions.filter((question) =>
      isQuestionVisible(question, choices),
    );
    if (page.questions.length && !visibleQuestions.length) return null;
    return (
      <section key={page.id} aria-label={page.title || undefined}>
        {page.title && <PageHeading>{page.title}</PageHeading>}
        {visibleQuestions.map((question) => {
          const title = renderQuestionTitle(question, questionsById, choices);
          if (question.type === "long_text") {
            return (
              <label key={question.id}>
                {title}
                <textarea
                  className="long-answer"
                  name={question.id}
                  rows={5}
                  maxLength={textAnswerLength.long_text}
                  required={question.required}
                />
              </label>
            );
          }
          const single = question.type === "single_choice";
          return single || question.type === "multiple_choice" ? (
            <fieldset key={question.id}>
              <legend>
                {title}
                {question.required && (
                  <span className="required"> Required</span>
                )}
              </legend>
              {question.options.map((option) => (
                <label className="choice" key={option.code}>
                  <input
                    type={single ? "radio" : "checkbox"}
                    name={question.id}
                    value={option.code}
                    required={single && question.required}
                    onChange={
                      !single || question.visibleWhen
                        ? undefined
                        : () =>
                            setChoices((previous) =>
                              new Map(previous).set(question.id, option.code),
                            )
                    }
                  />
                  {option.label}
                </label>
              ))}
            </fieldset>
          ) : (
            <label key={question.id}>
              {title}
              <input
                type={question.type === "short_text" ? "text" : "number"}
                name={question.id}
                step={
                  question.type === "number"
                    ? "any"
                    : question.type === "nps"
                      ? 1
                      : undefined
                }
                min={question.type === "nps" ? 0 : undefined}
                max={question.type === "nps" ? 10 : undefined}
                aria-describedby={
                  question.type === "nps" ? question.id + "-range" : undefined
                }
                maxLength={
                  question.type === "short_text"
                    ? textAnswerLength.short_text
                    : undefined
                }
                required={question.required}
              />
              {question.type === "nps" && (
                <span id={question.id + "-range"}>
                  Enter a whole number from 0 to 10.
                </span>
              )}
            </label>
          );
        })}
      </section>
    );
  });
}
