import {
  calendarDateBounds,
  textAnswerLength,
  type Answer,
} from "../../packages/survey-runtime/answers.ts";
import { useMemo, useState } from "react";
import {
  isQuestionVisible,
  ratingOptions,
  renderQuestionTitle,
  type SurveyDefinition,
} from "../../packages/survey-runtime/definition.ts";

import { questionsForDisplay } from "../../packages/survey-runtime/survey-structure.ts";

const matrixRowName = (questionId: string, rowCode: string) =>
  questionId + "/" + rowCode;

export function readAnswers(
  form: FormData,
  definition: SurveyDefinition,
): Answer[] {
  return definition.pages
    .flatMap(({ questions }) => questions)
    .flatMap<Answer>((question) => {
      if (question.type === "matrix") {
        const entries = question.rows.flatMap(({ code }) => {
          const selected = form.get(matrixRowName(question.id, code));
          return typeof selected === "string"
            ? [[code, selected] as const]
            : [];
        });
        return entries.length
          ? [{ questionId: question.id, value: Object.fromEntries(entries) }]
          : [];
      }
      if (question.type === "multiple_choice" || question.type === "ranking") {
        const selected = form
          .getAll(question.id)
          .filter(
            (value): value is string =>
              typeof value === "string" &&
              (question.type !== "ranking" || value !== ""),
          );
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
            question.type === "number" ||
            question.type === "nps" ||
            question.type === "rating"
              ? Number(raw)
              : raw,
        },
      ];
    });
}

export function QuestionFields({
  definition,
  pageHeading: PageHeading = "h2",
  onMatrixClear,
}: {
  definition: SurveyDefinition;
  pageHeading?: "h2" | "h3";
  onMatrixClear?: () => void;
}) {
  const [choices, setChoices] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );
  const questionsById = new Map(
    definition.pages.flatMap(({ questions }) =>
      questions.map((question) => [question.id, question] as const),
    ),
  );
  const displayOrder = useMemo(
    () =>
      definition.pages.map((page) => ({
        page,
        questions: questionsForDisplay(page),
      })),
    [definition.pages],
  );
  return displayOrder.map(({ page, questions }) => {
    const visibleQuestions = questions.filter((question) =>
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
          if (question.type === "ranking") {
            return (
              <fieldset key={question.id}>
                <legend>
                  {title}
                  {question.required && (
                    <span className="required"> Required</span>
                  )}
                </legend>
                <p>Choose a different option for each rank.</p>
                {question.options.map(({ code }, index) => (
                  <label key={code}>
                    Rank {index + 1}
                    <select
                      name={question.id}
                      required={question.required}
                      defaultValue=""
                    >
                      <option value="">Choose an option</option>
                      {question.options.map((option) => (
                        <option key={option.code} value={option.code}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </fieldset>
            );
          }
          if (question.type === "dropdown") {
            return (
              <label key={question.id}>
                {title}
                <select
                  name={question.id}
                  required={question.required}
                  defaultValue=""
                >
                  <option value="">Choose an option</option>
                  {question.options.map(({ code, label }) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            );
          }
          if (question.type === "date") {
            return (
              <label key={question.id}>
                {title}
                <input
                  type="date"
                  name={question.id}
                  {...calendarDateBounds}
                  required={question.required}
                />
              </label>
            );
          }
          if (question.type === "matrix") {
            return (
              <fieldset key={question.id}>
                <legend>
                  {title}
                  {question.required && (
                    <span className="required"> Required</span>
                  )}
                </legend>
                <p>
                  {question.required
                    ? "Choose one answer per row."
                    : "Choose one answer per row or leave all rows blank."}
                </p>
                {question.rows.map((row) => (
                  <fieldset key={row.code}>
                    <legend>{row.label}</legend>
                    {question.options.map((option) => (
                      <label className="choice" key={option.code}>
                        <input
                          type="radio"
                          name={matrixRowName(question.id, row.code)}
                          value={option.code}
                          required={question.required}
                        />
                        {option.label}
                      </label>
                    ))}
                  </fieldset>
                ))}
                {!question.required && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={(event) => {
                      const matrix = event.currentTarget.closest("fieldset");
                      matrix
                        ?.querySelectorAll<HTMLInputElement>(
                          'input[type="radio"]:checked',
                        )
                        .forEach((radio) => {
                          radio.checked = false;
                        });
                      onMatrixClear?.();
                    }}
                  >
                    Clear Matrix answers
                  </button>
                )}
              </fieldset>
            );
          }
          const single = question.type === "single_choice";
          const rating = question.type === "rating";
          const options = rating
            ? ratingOptions
            : single || question.type === "multiple_choice"
              ? question.options
              : undefined;
          return options ? (
            <fieldset key={question.id}>
              <legend>
                {title}
                {question.required && (
                  <span className="required"> Required</span>
                )}
              </legend>
              {options.map((option) => (
                <label className="choice" key={option.code}>
                  <input
                    type={single || rating ? "radio" : "checkbox"}
                    name={question.id}
                    value={option.code}
                    required={(single || rating) && question.required}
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
