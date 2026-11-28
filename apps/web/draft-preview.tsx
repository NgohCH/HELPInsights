import { useEffect, useRef, useState, type FormEvent } from "react";
import { parseAnswers } from "../../packages/survey-runtime/answers.ts";
import { assertSurveyResponseSize } from "../../packages/survey-runtime/response-size.ts";
import type { SurveyDefinition } from "../../packages/survey-runtime/definition.ts";
import { QuestionFields, readAnswers } from "./question-fields.tsx";

export function DraftPreview({
  definition,
  onClose,
  onHelp,
}: {
  definition: SurveyDefinition;
  onClose: () => void;
  onHelp: (button: HTMLButtonElement) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    heading.current?.focus();
  }, []);

  function resetCheck() {
    setChecked(false);
    setError("");
  }

  function checkAnswer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setChecked(false);
    setError("");
    try {
      const answers = readAnswers(
        new FormData(event.currentTarget),
        definition,
      );
      parseAnswers(definition, answers);
      assertSurveyResponseSize({
        surveyVersionId: "00000000-0000-0000-0000-000000000000",
        answers,
      });
      setChecked(true);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Check the preview answers",
      );
    }
  }

  return (
    <section className="panel preview" aria-label="Draft preview">
      <h2 ref={heading} tabIndex={-1}>
        {definition.title}
      </h2>
      {definition.description && <p>{definition.description}</p>}
      <form onSubmit={checkAnswer} onChange={resetCheck}>
        <QuestionFields
          definition={definition}
          pageHeading="h3"
          onMatrixClear={resetCheck}
        />
        <div className="actions">
          <button>Check preview answer</button>
          <button
            type="button"
            className="secondary"
            aria-controls="creator-user-guide"
            onClick={(event) => onHelp(event.currentTarget)}
          >
            Help with preview
          </button>
          <button type="button" className="secondary" onClick={onClose}>
            Close preview
          </button>
        </div>
      </form>
      {checked && (
        <p className="message" role="status">
          Preview answer checked
        </p>
      )}
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
