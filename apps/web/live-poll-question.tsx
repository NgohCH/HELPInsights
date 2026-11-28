import { useEffect, useState, type FormEvent } from "react";
import type { LiveSnapshot } from "../api/live-quiz-transport.ts";
import { api } from "./api.ts";
import type { LiveAccess } from "./use-live-connection.ts";

type Props = {
  question: NonNullable<LiveSnapshot["question"]>;
  access: LiveAccess;
  active: boolean;
  isHost: boolean;
  mode: LiveSnapshot["mode"];
  hasVoted?: boolean;
  yourScore?: LiveSnapshot["yourScore"];
  results: LiveSnapshot["results"];
  turnout: LiveSnapshot["turnout"];
};

export function LivePollQuestion({
  question,
  access,
  active,
  isHost,
  mode,
  hasVoted,
  yourScore,
  results,
  turnout,
}: Props) {
  const [choice, setChoice] = useState("");
  const [ballot, setBallot] = useState<{ answer: string; key: string }>();
  const [accepted, setAccepted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const deadline = question.closesAt;
  const mayAnswer = active && !expired;
  const classroom = mode === "classroom_learning";
  const cues = classroom && (
    <div aria-live="polite" className="classroom-cues">
      {question.hint && (
        <p>
          <strong>Hint</strong> {question.hint}
        </p>
      )}
      {question.explanation && (
        <p>
          <strong>Explanation</strong> {question.explanation}
        </p>
      )}
    </div>
  );
  const timing = deadline ? (
    <p>
      {expired
        ? "Answer time ended"
        : "Answers close at " + new Date(deadline).toLocaleTimeString()}
    </p>
  ) : null;

  useEffect(() => {
    if (!deadline) return;
    const delay = Date.parse(deadline) - Date.now();
    if (delay <= 0) {
      setExpired(true);
      return;
    }
    const timer = window.setTimeout(() => setExpired(true), delay);
    return () => window.clearTimeout(timer);
  }, [deadline]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!mayAnswer || submitting || !choice || !access.authorization) return;
    const attempt =
      ballot?.answer === choice
        ? ballot
        : { answer: choice, key: crypto.randomUUID() };
    setBallot(attempt);
    setSubmitting(true);
    setError("");
    try {
      await api("/live-sessions/" + access.id + "/answers", {
        method: "POST",
        body: {
          questionId: question.id,
          answer: choice,
          openedRevision: question.openedRevision,
        },
        headers: {
          Authorization: access.authorization,
          "Idempotency-Key": attempt.key,
        },
      });
      setAccepted(true);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Answer unavailable",
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (isHost)
    return (
      <section
        aria-label={classroom ? "Classroom question" : "Live poll results"}
      >
        <h3>{question.title}</h3>
        {timing}
        {classroom ? (
          cues
        ) : mode === "game_show" ? (
          <p>Scores are private.</p>
        ) : results ? (
          <>
            <p>{results.total} votes</p>
            <ul>
              {question.options.map((option) => (
                <li key={option.code}>
                  {option.label}{" "}
                  <output aria-label={option.label}>
                    {results.counts.find((count) => count.code === option.code)
                      ?.count ?? 0}
                  </output>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>
            {turnout
              ? "At least " + turnout + " votes submitted"
              : "Fewer than five votes submitted"}
            . Counts are available after closing when privacy rules permit.
          </p>
        )}
      </section>
    );

  if (hasVoted || accepted)
    return (
      <section aria-label={classroom ? "Classroom answer" : "Live poll vote"}>
        <h3>{question.title}</h3>
        <p>{mode === "live_poll" ? "Vote received" : "Answer received"}</p>
        {cues}
        {classroom && yourScore !== undefined && <p>Your score: {yourScore}</p>}
      </section>
    );

  return (
    <form onSubmit={submit}>
      {timing}
      <fieldset disabled={!mayAnswer || submitting}>
        <legend>{question.title}</legend>
        {question.options.map((option) => (
          <label key={option.code}>
            <input
              name="poll-choice"
              type="radio"
              value={option.code}
              required
              checked={choice === option.code}
              onChange={() => setChoice(option.code)}
            />
            {option.label}
          </label>
        ))}
      </fieldset>
      {cues}
      <button disabled={!mayAnswer || submitting || !choice}>
        {mode === "live_poll" ? "Submit vote" : "Submit answer"}
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
