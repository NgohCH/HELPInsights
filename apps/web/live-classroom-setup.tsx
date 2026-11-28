import { useState } from "react";
import type { ClassroomLaunchQuestion } from "../api/live-quiz.ts";

const cueLimit = 500;

export function readClassroomSetup(
  fields: FormData,
  questions: ClassroomLaunchQuestion[],
) {
  const privateScoring = fields.has("privateScoring");
  const rules = questions.flatMap(({ code }) => {
    const hint = String(fields.get("hint:" + code) ?? "").trim();
    const explanation = String(fields.get("explanation:" + code) ?? "").trim();
    const correctOptionCode = String(fields.get("correct:" + code) ?? "");
    if (!hint && !explanation && !correctOptionCode) return [];
    return [
      {
        questionCode: code,
        ...(hint && { hint }),
        ...(explanation && { explanation }),
        ...(correctOptionCode && { correctOptionCode }),
      },
    ];
  });
  return { privateScoring, questions: rules };
}

export function ClassroomSetup({
  questions,
}: {
  questions: ClassroomLaunchQuestion[];
}) {
  const [privateScoring, setPrivateScoring] = useState(false);
  return (
    <>
      <label className="classroom-scoring">
        <input
          type="checkbox"
          name="privateScoring"
          checked={privateScoring}
          onChange={(event) => setPrivateScoring(event.currentTarget.checked)}
        />
        Enable private scoring
      </label>
      {questions.map(({ code, title, options }) => (
        <fieldset key={code} className="classroom-question-setup">
          <legend>{title}</legend>
          <label>
            Hint
            <textarea name={"hint:" + code} rows={2} maxLength={cueLimit} />
          </label>
          <label>
            Explanation
            <textarea
              name={"explanation:" + code}
              rows={2}
              maxLength={cueLimit}
            />
          </label>
          <label>
            Correct answer
            <select name={"correct:" + code} required={privateScoring}>
              <option value="">Choose an answer</option>
              {options.map((option) => (
                <option key={option.code} value={option.code}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
      ))}
    </>
  );
}
