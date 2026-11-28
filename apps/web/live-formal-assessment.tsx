import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { Option } from "../../packages/survey-runtime/definition.ts";
import { api } from "./api.ts";
import { useLiveConnection } from "./use-live-connection.ts";

export type FormalPublication = {
  id: string;
  title: string;
  questions: { code: string; title: string; options: Option[] }[];
};

type FormalQuestion = {
  id: string;
  title: string;
  options: Option[];
  openedRevision: number;
  open: boolean;
};
export type FormalSnapshot = {
  id: string;
  mode: "formal_assessment";
  state: "lobby" | "running" | "ended";
  revision: number;
  question?: FormalQuestion;
  hasNextQuestion?: boolean;
  hasVoted?: boolean;
  resultsReleased?: boolean;
  yourScore?: { points: number; maximum: number };
};
type FormalLobby = { id: string; pin: string; pinExpiresAt: string };
type FormalAttempt = { roomId: string };
type HostCommand =
  "start" | "next_question" | "close_question" | "end" | "release_results";
type FormalPreparation = {
  publication: FormalPublication;
  surveyId: string;
  onRoomOpened: (id: string) => void;
};

export const formalRoomPath =
  /^\/live\/assessment\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

function assessmentApi(roomId: string) {
  return "/live-assessments/" + roomId;
}

export function FormalPresenter({
  presentation,
  hidden = false,
  onReturn,
  onRoomUnavailable,
}: {
  presentation: FormalPreparation | { roomId: string };
  hidden?: boolean;
  onReturn: () => void;
  onRoomUnavailable: (id: string) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const restoreCommandFocus = useRef(false);
  const [lobby, setLobby] = useState<FormalLobby>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const preparation = "publication" in presentation ? presentation : undefined;
  const roomId =
    lobby?.id ?? ("roomId" in presentation ? presentation.roomId : undefined);
  const access = useMemo(
    () => (roomId ? { id: roomId, audience: "host" as const } : undefined),
    [roomId],
  );
  const { snapshot, connection, acceptSnapshot } =
    useLiveConnection<FormalSnapshot>(access, 0);

  useEffect(() => {
    if (!hidden) heading.current?.focus();
  }, [hidden, roomId]);

  useEffect(() => {
    if (roomId && (connection === "forbidden" || snapshot?.resultsReleased))
      onRoomUnavailable(roomId);
  }, [roomId, connection, snapshot?.resultsReleased, onRoomUnavailable]);

  useEffect(() => {
    if (pending || hidden || !restoreCommandFocus.current) return;
    restoreCommandFocus.current = false;
    if (document.activeElement !== document.body) return;
    (
      controls.current?.querySelector<HTMLButtonElement>(
        "button:not(:disabled)",
      ) ?? title.current
    )?.focus();
  }, [pending, hidden]);

  async function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !preparation) return;
    const { publication, surveyId, onRoomOpened } = preparation;
    const fields = new FormData(event.currentTarget);
    const questions = publication.questions.map(({ code }) => ({
      questionCode: code,
      correctOptionCode: String(fields.get(code) ?? ""),
    }));
    setPending(true);
    setError("");
    try {
      const { data } = await api<FormalLobby>("/live-sessions", {
        token: "",
        method: "POST",
        body: {
          mode: "formal_assessment",
          surveyId,
          quizVersionId: publication.id,
          assessment: { questions },
        },
      });
      setLobby(data);
      onRoomOpened(data.id);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not open the assessment",
      );
    } finally {
      setPending(false);
    }
  }

  async function send(command: HostCommand) {
    if (!roomId || !snapshot || pending || connection !== "connected") return;
    setPending(true);
    setError("");
    try {
      const { data } = await api<FormalSnapshot>(
        assessmentApi(roomId) + "/commands",
        {
          token: "",
          method: "POST",
          body: { command, expectedRevision: String(snapshot.revision) },
        },
      );
      acceptSnapshot(data);
      restoreCommandFocus.current = true;
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not update the assessment",
      );
    } finally {
      setPending(false);
    }
  }

  const { state, question, hasNextQuestion, resultsReleased } = snapshot ?? {};
  const commandDisabled = pending || connection !== "connected";
  return (
    <main className="shell" hidden={hidden}>
      <header className="brand">
        <h1 ref={heading} tabIndex={-1}>
          {roomId ? "Formal Assessment" : "Formal Assessment setup"}
        </h1>
        <button
          type="button"
          className="secondary"
          onClick={onReturn}
          disabled={pending}
        >
          Back to survey
        </button>
      </header>
      <section className="panel" aria-label="Formal Assessment presenter">
        <h2 ref={title} tabIndex={-1}>
          {preparation?.publication.title ?? "Assessment controls"}
        </h2>
        {!roomId && preparation ? (
          <form onSubmit={(event) => void open(event)}>
            <p>
              Choose one correct answer for every question before opening the
              lobby.
            </p>
            {preparation.publication.questions.map(
              ({ code, title, options }) => (
                <fieldset
                  className="formal-question-setup"
                  key={code}
                  disabled={pending}
                >
                  <legend>{title}</legend>
                  <label>
                    Correct answer
                    <select name={code} required defaultValue="">
                      <option value="">Choose an answer</option>
                      {options.map(({ code, label }) => (
                        <option key={code} value={code}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                </fieldset>
              ),
            )}
            <button disabled={pending}>Open live lobby</button>
          </form>
        ) : connection === "forbidden" ? (
          <p role="alert">Assessment unavailable</p>
        ) : (
          <>
            {connection !== "connected" && (
              <p role="status">Connecting to the assessment</p>
            )}
            {state === "lobby" && connection === "connected" && (
              <>
                {lobby ? (
                  <>
                    <p>
                      Join PIN <strong>{lobby.pin}</strong>
                    </p>
                    <p>
                      PIN expires at{" "}
                      {new Date(lobby.pinExpiresAt).toLocaleTimeString()}.
                    </p>
                  </>
                ) : (
                  <p>Learners can use the PIN shared when the lobby opened.</p>
                )}
                <a
                  href="/live/assessment/join"
                  target="_blank"
                  rel="noreferrer"
                >
                  Open learner join page
                </a>
              </>
            )}
            {question && state === "running" && <h3>{question.title}</h3>}
            <div className="actions" ref={controls}>
              {state === "lobby" && (
                <button
                  disabled={commandDisabled}
                  onClick={() => void send("start")}
                >
                  Start assessment
                </button>
              )}
              {state === "running" &&
                (question?.open ? (
                  <button
                    disabled={commandDisabled}
                    onClick={() => void send("close_question")}
                  >
                    Close question
                  </button>
                ) : (
                  <>
                    {(!question || hasNextQuestion) && (
                      <button
                        disabled={commandDisabled}
                        onClick={() => void send("next_question")}
                      >
                        {question ? "Next question" : "Open first question"}
                      </button>
                    )}
                    {question && (
                      <button
                        className="secondary"
                        disabled={commandDisabled}
                        onClick={() => void send("end")}
                      >
                        End assessment
                      </button>
                    )}
                  </>
                ))}
              {state === "ended" && !resultsReleased && (
                <button
                  disabled={commandDisabled}
                  onClick={() => void send("release_results")}
                >
                  Release results
                </button>
              )}
            </div>
            {state === "ended" && resultsReleased && (
              <p role="status">Results released</p>
            )}
          </>
        )}
        {error && (
          <p className="message error" role="alert">
            {error}
          </p>
        )}
      </section>
    </main>
  );
}

export function FormalLearner({ roomId: initialRoomId }: { roomId?: string }) {
  const [roomId, setRoomId] = useState(initialRoomId);
  const [session, setSession] = useState<
    "checking" | "signed-out" | "signed-in"
  >("checking");
  const [admitted, setAdmitted] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const returnPath = roomId
    ? "/live/assessment/" + roomId
    : "/live/assessment/join";
  const access = useMemo(
    () =>
      roomId && admitted
        ? { id: roomId, audience: "learner" as const }
        : undefined,
    [roomId, admitted],
  );
  const { snapshot, connection } = useLiveConnection<FormalSnapshot>(access, 0);

  useEffect(() => {
    const controller = new AbortController();
    const options = { token: "", signal: controller.signal };
    async function check() {
      try {
        const { data } = await api<{ kind: "university" | "public" }>(
          "/browser-session",
          options,
        );
        if (controller.signal.aborted) return;
        if (data.kind !== "university") {
          setSession("signed-out");
          return;
        }
        setSession("signed-in");
      } catch {
        if (!controller.signal.aborted) setSession("signed-out");
        return;
      }
      if (!initialRoomId) return;
      try {
        await api<FormalAttempt>(
          assessmentApi(initialRoomId) + "/attempt",
          options,
        );
        if (!controller.signal.aborted) setAdmitted(true);
      } catch {
        if (!controller.signal.aborted) setError("Assessment unavailable");
      }
    }
    void check();
    return () => controller.abort();
  }, [initialRoomId]);

  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const pin = String(new FormData(event.currentTarget).get("pin") ?? "");
    setPending(true);
    setError("");
    try {
      const { data } = await api<FormalAttempt>("/live-assessments/join", {
        token: "",
        method: "POST",
        body: { pin },
      });
      const destination = "/live/assessment/" + data.roomId;
      if (!formalRoomPath.test(destination))
        throw new Error("Assessment unavailable");
      window.history.replaceState(window.history.state, "", destination);
      setRoomId(data.roomId);
      setAdmitted(true);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Assessment unavailable",
      );
    } finally {
      setPending(false);
    }
  }

  const visible = connection === "connected" ? snapshot : undefined;
  return (
    <main className="shell">
      <header className="brand">
        <h1>
          {visible?.state === "lobby"
            ? "Formal Assessment lobby"
            : "Formal Assessment"}
        </h1>
      </header>
      <section className="panel" aria-label="Formal Assessment learner">
        {session === "checking" && (
          <p role="status">Checking your University session</p>
        )}
        {session === "signed-out" && (
          <a
            href={
              "/auth/university/start?returnTo=" +
              encodeURIComponent(returnPath)
            }
          >
            Sign in with University account
          </a>
        )}
        {session === "signed-in" && !roomId && (
          <form onSubmit={(event) => void join(event)}>
            <label>
              Join PIN
              <input
                name="pin"
                inputMode="numeric"
                autoComplete="off"
                pattern="[0-9]{8}"
                maxLength={8}
                required
              />
            </label>
            <button disabled={pending}>Join Formal Assessment</button>
          </form>
        )}
        {session === "signed-in" &&
          roomId &&
          !visible &&
          !error &&
          (connection === "forbidden" ? (
            <p role="alert">Assessment unavailable</p>
          ) : (
            <p role="status">Connecting to the assessment</p>
          ))}
        {visible?.state === "lobby" && (
          <p role="status">Waiting for the presenter to start.</p>
        )}
        {visible?.state === "running" &&
          (visible.question && roomId ? (
            <FormalAnswer
              key={visible.question.openedRevision}
              question={visible.question}
              roomId={roomId}
              hasVoted={Boolean(visible.hasVoted)}
            />
          ) : (
            <p role="status">
              Waiting for the presenter to open the first question.
            </p>
          ))}
        {visible?.state === "ended" && (
          <p role="status">
            {visible.yourScore
              ? `Your score: ${visible.yourScore.points} of ${visible.yourScore.maximum}`
              : "Results have not been released"}
          </p>
        )}
        {error && (
          <p className="message error" role="alert">
            {error}
          </p>
        )}
      </section>
    </main>
  );
}

function FormalAnswer({
  question,
  roomId,
  hasVoted,
}: {
  question: FormalQuestion;
  roomId: string;
  hasVoted: boolean;
}) {
  const [choice, setChoice] = useState("");
  const [received, setReceived] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const lastAnswer = useRef<{ choice: string; key: string }>(null);
  const receipt = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (received && document.activeElement === document.body)
      receipt.current?.focus();
  }, [received]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!choice || !question.open || pending) return;
    const attempt =
      lastAnswer.current?.choice === choice
        ? lastAnswer.current
        : { choice, key: crypto.randomUUID() };
    lastAnswer.current = attempt;
    setPending(true);
    setError("");
    try {
      await api(assessmentApi(roomId) + "/answers", {
        token: "",
        method: "POST",
        body: {
          questionId: question.id,
          answer: choice,
          openedRevision: question.openedRevision,
        },
        headers: { "Idempotency-Key": attempt.key },
      });
      setReceived(true);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not submit the answer",
      );
    } finally {
      setPending(false);
    }
  }

  if (hasVoted || received)
    return (
      <div>
        <h2>{question.title}</h2>
        <p role="status" ref={receipt} tabIndex={-1}>
          Answer received
        </p>
      </div>
    );
  if (!question.open)
    return (
      <div>
        <h2>{question.title}</h2>
        <p role="status">Question closed</p>
      </div>
    );
  return (
    <form onSubmit={(event) => void submit(event)}>
      <fieldset disabled={pending}>
        <legend>{question.title}</legend>
        {question.options.map(({ code, label }) => (
          <label className="choice" key={code}>
            <input
              name="assessment-answer"
              type="radio"
              value={code}
              required
              checked={choice === code}
              onChange={() => setChoice(code)}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <button disabled={pending || !choice}>Submit answer</button>
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
