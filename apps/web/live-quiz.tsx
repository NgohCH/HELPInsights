import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "./api.ts";
import { ShareQr } from "./share-qr.tsx";

import { LivePollQuestion } from "./live-poll-question.tsx";
import { ClassroomSetup, readClassroomSetup } from "./live-classroom-setup.tsx";
import type {
  ClassroomLaunchQuestion,
  LiveLaunchQuestion,
} from "../api/live-quiz.ts";
import type { LiveSnapshot } from "../api/live-quiz-transport.ts";
import type { Option } from "../../packages/survey-runtime/definition.ts";
import { useLiveConnection, type LiveAccess } from "./use-live-connection.ts";

export function canResumePresentation(room: LiveSnapshot) {
  return (
    room.state === "lobby" ||
    room.state === "running" ||
    room.state === "paused" ||
    (room.state === "ended" &&
      room.mode === "game_show" &&
      !room.scoresReleased)
  );
}

export type LiveMode = LiveSnapshot["mode"];
export type LiveVersion = {
  id: string;
  title: string;
  options?: Option[];
  gameShowQuestions?: LiveLaunchQuestion[];
  classroomQuestions?: ClassroomLaunchQuestion[];
  surveyId?: string;
};
export type ShowPresenter = (
  mode: LiveMode,
  version: LiveVersion,
  trigger: HTMLButtonElement,
) => void;

export function LivePresentationActions({
  version,
  disabled,
  onPresent,
}: {
  version: LiveVersion;
  disabled: boolean;
  onPresent: ShowPresenter;
}) {
  return (
    <div className="actions">
      <button
        type="button"
        className="secondary"
        disabled={disabled}
        onClick={(event) =>
          onPresent("live_poll", version, event.currentTarget)
        }
      >
        {modeLabels.live_poll.prepare}
      </button>
      {(version.options || version.gameShowQuestions) && (
        <button
          type="button"
          className="secondary"
          disabled={disabled}
          onClick={(event) =>
            onPresent("game_show", version, event.currentTarget)
          }
        >
          {modeLabels.game_show.prepare}
        </button>
      )}
      {version.classroomQuestions && (
        <button
          type="button"
          className="secondary"
          disabled={disabled}
          onClick={(event) =>
            onPresent("classroom_learning", version, event.currentTarget)
          }
        >
          {modeLabels.classroom_learning.prepare}
        </button>
      )}
    </div>
  );
}

type PreparedPresentation = {
  returnToSurvey(): void;
  onRoomUnavailable?(id: string): void;
} & (
  | {
      token: string;
      versionId: string;
      surveyId?: string;
      title: string;
      options?: { code: string; label: string }[];
      gameShowQuestions?: LiveLaunchQuestion[];
      classroomQuestions?: ClassroomLaunchQuestion[];
      onRoomOpened?(id: string): void;
    }
  | { roomId: string }
);

type HostLobby = LiveSnapshot & { pin: string; pinExpiresAt: string };
type GuestLobby = { snapshot: LiveSnapshot; participantToken: string };

const actions = {
  lobby: ["start", "end"],
  running: ["pause", "end"],
  paused: ["resume", "end"],
  ended: ["archive"],
  archived: [],
} as const;

const commandLabels = {
  start: "Start",
  pause: "Pause",
  resume: "Resume",
  end: "End",
  archive: "Archive",
};

const modeLabels = {
  live_poll: {
    title: "Live Poll",
    subject: "live poll",
    prepare: "Present a Live Poll",
  },
  game_show: {
    title: "Game Show",
    subject: "game",
    prepare: "Present a Game Show",
  },
  classroom_learning: {
    title: "Classroom Learning",
    subject: "classroom",
    prepare: "Present Classroom Learning",
  },
};

const connectionLabels = {
  connecting: "Connecting to the lobby",
  connected: "Connected to the lobby",
  reconnecting: "Reconnecting to the lobby",
  forbidden: "Access to this lobby expired",
};
const classroomBodyLimit = 65_536;

function readGameScoring(fields: FormData, questions?: LiveLaunchQuestion[]) {
  if (questions)
    return {
      questions: questions.map(({ code }) => ({
        questionCode: code,
        correctOptionCode: String(
          fields.get("correctOptionCode:" + code),
        ).trim(),
        durationSeconds: Number(fields.get("durationSeconds:" + code)),
      })),
    };
  return {
    correctOptionCode: String(fields.get("correctOptionCode")).trim(),
    durationSeconds: Number(fields.get("durationSeconds")),
  };
}

export function LiveQuiz({
  isHost,
  mode = "live_poll",
  prepared,
  hidden = false,
}: {
  isHost: boolean;
  mode?: LiveMode;
  prepared?: PreparedPresentation;
  hidden?: boolean;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const isPrepared = prepared !== undefined;
  useEffect(() => {
    if (isPrepared && !hidden) title.current?.focus();
  }, [isPrepared, hidden]);
  const setup = prepared && "versionId" in prepared ? prepared : undefined;
  const roomId = prepared && "roomId" in prepared ? prepared.roomId : undefined;
  const [access, setAccess] = useState<LiveAccess | undefined>(() =>
    roomId ? { id: roomId, authorization: null } : undefined,
  );
  const [refresh, setRefresh] = useState(0);
  const { snapshot, connection } = useLiveConnection(access, refresh);
  const [hostLobby, setHostLobby] = useState<HostLobby>();
  const [expiredLobbyId, setExpiredLobbyId] = useState<string>();
  const [guestPin, setGuestPin] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [privatePoints, setPrivatePoints] = useState<number>();
  const activeMode = snapshot?.mode ?? mode;
  const labels = modeLabels[activeMode];
  const onRoomUnavailable = prepared?.onRoomUnavailable;
  const displayedLobby = hostLobby?.id === snapshot?.id ? hostLobby : undefined;
  const lobbyExpiry = Date.parse(displayedLobby?.pinExpiresAt ?? "");
  const hasExpiredPin =
    displayedLobby &&
    (expiredLobbyId === displayedLobby.id || !(lobbyExpiry > Date.now()));
  const shareableLobby = hasExpiredPin ? undefined : displayedLobby;

  useEffect(() => {
    if (!displayedLobby) return;
    const timer = window.setTimeout(
      () => setExpiredLobbyId(displayedLobby.id),
      Math.max(0, lobbyExpiry - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [displayedLobby, lobbyExpiry]);

  useEffect(() => {
    if (isHost) return;

    function readJoinFragment() {
      if (!location.hash.startsWith("#pin=")) return;
      const pin = /^#pin=([0-9]{8})$/.exec(location.hash)?.[1] ?? "";
      history.replaceState(
        history.state,
        "",
        location.pathname + location.search,
      );
      setGuestPin(pin);
    }

    readJoinFragment();
    window.addEventListener("hashchange", readJoinFragment);
    return () => window.removeEventListener("hashchange", readJoinFragment);
  }, [isHost]);

  useEffect(() => {
    if (
      access &&
      (connection === "forbidden" ||
        (snapshot?.id === access.id && !canResumePresentation(snapshot)))
    ) {
      onRoomUnavailable?.(access.id);
    }
  }, [access, connection, snapshot, onRoomUnavailable]);

  async function run(operation: () => Promise<void>) {
    setError("");
    setPending(true);
    try {
      await operation();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Request failed");
    } finally {
      setPending(false);
    }
  }

  function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void run(async () => {
      let newAccess: LiveAccess;
      if (isHost) {
        const token = setup?.token ?? String(fields.get("token")).trim();
        const body = {
          mode,
          quizVersionId:
            setup?.versionId ?? String(fields.get("version")).trim(),
          ...(setup?.surveyId && { surveyId: setup.surveyId }),
          ...(mode === "game_show"
            ? {
                scoring: readGameScoring(fields, setup?.gameShowQuestions),
              }
            : {}),
          ...(mode === "classroom_learning" &&
            setup?.classroomQuestions && {
              classroom: readClassroomSetup(fields, setup.classroomQuestions),
            }),
        };
        if (
          mode === "classroom_learning" &&
          new TextEncoder().encode(JSON.stringify(body)).byteLength >
            classroomBodyLimit
        )
          throw new Error(
            "Classroom setup exceeds 65,536 UTF-8 bytes. Shorten the cues or use a shorter lesson.",
          );
        const { data } = await api<HostLobby>("/live-sessions", {
          token,
          method: "POST",
          body,
        });
        setHostLobby(data);
        setup?.onRoomOpened?.(data.id);
        newAccess = {
          id: data.id,
          authorization: token ? "Bearer " + token : null,
        };
      } else {
        const { data } = await api<GuestLobby>("/live-sessions/join", {
          method: "POST",
          body: { pin: String(fields.get("pin")).trim() },
        });
        newAccess = {
          id: data.snapshot.id,
          authorization: "Participant " + data.participantToken,
        };
      }
      setAccess(newAccess);
    });
  }

  function sendCommand(
    command:
      | keyof typeof commandLabels
      | "next_question"
      | "close_question"
      | "show_hint"
      | "reveal_explanation"
      | "release_scores",
  ) {
    if (!access || !snapshot || connection !== "connected") return;
    void run(async () => {
      await api<LiveSnapshot>("/live-sessions/" + access.id + "/commands", {
        ...(access.authorization
          ? { headers: { Authorization: access.authorization } }
          : { token: "" }),
        method: "POST",
        body: { command, expectedRevision: String(snapshot.revision) },
      });
    });
  }

  function viewScore() {
    const authorization = access?.authorization;
    if (isHost || !access || !authorization || connection !== "connected")
      return;
    void run(async () => {
      const { data } = await api<{ points: number }>(
        "/live-sessions/" + access.id + "/results",
        { headers: { Authorization: authorization } },
      );
      setPrivatePoints(data.points);
    });
  }

  return (
    <main className="shell" hidden={hidden}>
      <header className="brand">
        <h1 ref={title} tabIndex={-1}>
          Live Quiz Arena
        </h1>
        {prepared && (
          <button
            className="secondary"
            type="button"
            onClick={prepared.returnToSurvey}
          >
            Return to survey
          </button>
        )}
      </header>
      <section className="panel compact">
        <h2>
          {snapshot
            ? labels.title + " " + snapshot.state
            : roomId
              ? "Resume live presentation"
              : isHost
                ? labels.prepare
                : "Join a live quiz"}
        </h2>
        {setup && <p>{setup.title}</p>}
        {access ? (
          <>
            <p role="status">{connectionLabels[connection]}</p>
            {isHost && snapshot?.state === "lobby" && (
              <p>
                {shareableLobby ? (
                  <>
                    Join PIN{" "}
                    <output aria-label="Join PIN">{shareableLobby.pin}</output>
                    {" · "}Expires at{" "}
                    {new Date(lobbyExpiry).toLocaleTimeString()}
                  </>
                ) : hasExpiredPin ? (
                  <span role="status">This lobby PIN has expired.</span>
                ) : (
                  "Guests can use the PIN you shared until it expires"
                )}
                {" · "}
                <a href="/live/join">Open guest join page</a>
              </p>
            )}
            {isHost &&
              shareableLobby &&
              snapshot?.state === "lobby" &&
              connection === "connected" && (
                <ShareQr
                  kind="lobby"
                  path={"/live/join#pin=" + shareableLobby.pin}
                  disabled={pending}
                />
              )}
            {isHost && snapshot && actions[snapshot.state].length > 0 && (
              <div>
                {actions[snapshot.state].map((command) => (
                  <button
                    key={command}
                    disabled={pending || connection !== "connected"}
                    onClick={() => sendCommand(command)}
                  >
                    {commandLabels[command]} {labels.subject}
                  </button>
                ))}
              </div>
            )}
            {isHost &&
              snapshot?.state === "running" &&
              (!snapshot.question || snapshot.hasNextQuestion) && (
                <button
                  disabled={pending || connection !== "connected"}
                  onClick={() => sendCommand("next_question")}
                >
                  {snapshot.question ? "Next question" : "Open first question"}
                </button>
              )}
            {isHost &&
              (snapshot?.question?.open || snapshot?.canCloseQuestion) && (
                <button
                  disabled={pending || connection !== "connected"}
                  onClick={() => sendCommand("close_question")}
                >
                  Close question
                </button>
              )}
            {isHost && snapshot?.canShowHint && (
              <button
                disabled={pending || connection !== "connected"}
                onClick={() => sendCommand("show_hint")}
              >
                Show hint
              </button>
            )}
            {isHost && snapshot?.canRevealExplanation && (
              <button
                disabled={pending || connection !== "connected"}
                onClick={() => sendCommand("reveal_explanation")}
              >
                Reveal explanation
              </button>
            )}
            {isHost &&
              activeMode === "game_show" &&
              snapshot?.state === "ended" &&
              !snapshot.scoresReleased && (
                <button
                  type="button"
                  disabled={pending || connection !== "connected"}
                  onClick={() => sendCommand("release_scores")}
                >
                  Release scores
                </button>
              )}
            {isHost && snapshot?.scoresReleased && (
              <p aria-live="polite">Scores released</p>
            )}
            {!isHost &&
              activeMode === "game_show" &&
              (snapshot?.state === "ended" || snapshot?.state === "archived") &&
              (privatePoints === undefined ? (
                <button
                  type="button"
                  disabled={pending || connection !== "connected"}
                  onClick={viewScore}
                >
                  View my score
                </button>
              ) : (
                connection === "connected" && (
                  <p aria-live="polite">Your score is {privatePoints} points</p>
                )
              ))}
            {snapshot?.question && (
              <LivePollQuestion
                key={
                  snapshot.question.id + ":" + snapshot.question.openedRevision
                }
                question={snapshot.question}
                access={access}
                active={snapshot.question.open && connection === "connected"}
                isHost={isHost}
                mode={activeMode}
                hasVoted={snapshot.hasVoted}
                yourScore={snapshot.yourScore}
                results={snapshot.results}
                turnout={snapshot.turnout}
              />
            )}
            <button onClick={() => setRefresh((generation) => generation + 1)}>
              Refresh lobby
            </button>
          </>
        ) : (
          <form onSubmit={open}>
            {isHost ? (
              <>
                {!prepared && (
                  <>
                    <label>
                      Development session token
                      <input
                        autoComplete="off"
                        name="token"
                        type="password"
                        required
                      />
                    </label>
                    <label>
                      Published quiz version ID
                      <input name="version" maxLength={36} required />
                    </label>
                  </>
                )}
                {mode === "game_show" &&
                  setup?.gameShowQuestions?.map((question) => (
                    <fieldset key={question.code}>
                      <legend>{question.title}</legend>
                      <label>
                        Correct answer
                        <select
                          name={"correctOptionCode:" + question.code}
                          required
                        >
                          <option value="">Choose an answer</option>
                          {question.options.map(({ code, label }) => (
                            <option key={code} value={code}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Answer time in seconds
                        <input
                          type="number"
                          name={"durationSeconds:" + question.code}
                          min={5}
                          max={120}
                          required
                        />
                      </label>
                    </fieldset>
                  ))}
                {mode === "game_show" && !setup?.gameShowQuestions && (
                  <>
                    {setup?.options ? (
                      <label>
                        Correct answer
                        <select name="correctOptionCode" required>
                          <option value="">Choose an answer</option>
                          {setup.options.map(({ code, label }) => (
                            <option key={code} value={code}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <label>
                        Correct option code
                        <input
                          name="correctOptionCode"
                          maxLength={64}
                          autoComplete="off"
                          required
                        />
                      </label>
                    )}
                    <label>
                      Answer time in seconds
                      <input
                        name="durationSeconds"
                        type="number"
                        min={5}
                        max={120}
                        required
                      />
                    </label>
                  </>
                )}
                {mode === "classroom_learning" && setup?.classroomQuestions && (
                  <ClassroomSetup questions={setup.classroomQuestions} />
                )}
              </>
            ) : (
              <label>
                Join PIN
                <input
                  autoComplete="off"
                  name="pin"
                  value={guestPin}
                  onChange={(event) => setGuestPin(event.currentTarget.value)}
                  inputMode="numeric"
                  pattern="[0-9]{8}"
                  maxLength={8}
                  required
                />
              </label>
            )}
            <button disabled={pending}>
              {isHost ? "Open live lobby" : "Join live lobby"}
            </button>
          </form>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
    </main>
  );
}
