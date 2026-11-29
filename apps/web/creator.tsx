import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  api,
  signOutBrowserSession,
  type BrowserSessionKind,
  type Workspace,
} from "./api.ts";
import { Results } from "./results.tsx";
import { ShareQr } from "./share-qr.tsx";
import { WorkspaceSurveys } from "./workspace-surveys.tsx";
import { ResearchStudies } from "./research-studies.tsx";
import {
  canResumePresentation,
  LivePresentationActions,
  LiveQuiz,
  type LiveMode,
  type LiveVersion,
  type ShowPresenter,
} from "./live-quiz.tsx";
import type { LiveSnapshot } from "../api/live-quiz-transport.ts";
import type { LiveLaunchPublication } from "../api/live-quiz.ts";
import {
  FormalPresenter,
  type FormalPublication,
  type FormalSnapshot,
} from "./live-formal-assessment.tsx";
import { FeatureCatalogue } from "./features.tsx";
import { DraftPreview } from "./draft-preview.tsx";
import { useResponseLimit, ResponseLimitField } from "./response-limit.tsx";
import { PublishAudience, usePublishAudience } from "./publish-audience.tsx";
import { FeedbackFields, readFeedbackDefinition } from "./guided-feedback.tsx";
import { TemplateLibrary } from "./templates.tsx";
import { UserGuide } from "./user-guide.tsx";
import type {
  Question,
  SurveyDefinition,
} from "../../packages/survey-runtime/definition.ts";

type Draft = { id: string; etag: string };

const roomStorageKey = "helpinsights.live-presentation";
const formalRoomStorageKey = "helpinsights.formal-presentation";

function rememberedRoom(key = roomStorageKey) {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function rememberRoom(id: string | null, key = roomStorageKey) {
  try {
    if (id) window.sessionStorage.setItem(key, id);
    else window.sessionStorage.removeItem(key);
  } catch {
    // Presenting still works when browser storage is unavailable.
  }
}

export function Creator({
  researchStudies = false,
  universitySignIn,
  publicCreatorSignIn,
  developmentSignIn,
  syntheticCaseHandoff,
  syntheticInvitationLinks,
  liveQuizEnabled,
  gameShowEnabled,
}: {
  researchStudies?: boolean;
  universitySignIn: boolean;
  publicCreatorSignIn: boolean;
  developmentSignIn: boolean;
  syntheticCaseHandoff: boolean;
  syntheticInvitationLinks: boolean;
  liveQuizEnabled: boolean;
  gameShowEnabled: boolean;
}) {
  const [browserSession, setBrowserSession] =
    useState<BrowserSessionKind | null>(null);
  const institutionalSession = browserSession === "university";
  const publicCreator = browserSession === "public";
  const canPresentLive = liveQuizEnabled && !publicCreator;
  const [token, setToken] = useState("");
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
  const [workspaceId, setWorkspaceId] = useState("");
  const [savedSurveyWriting, setSavedSurveyWriting] = useState(false);
  const [followUpWhen, setFollowUpWhen] = useState("");
  const [npsWorkspaceId, setNpsWorkspaceId] = useState<string | null>(null);
  const [questionType, setQuestionType] = useState<"single_choice" | "nps">(
    "single_choice",
  );
  const canAuthorNps = workspaceId === npsWorkspaceId;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [startingPoint, setStartingPoint] = useState<
    "simple" | "feedback" | "returned"
  >("simple");
  const guided = startingPoint === "feedback";
  const guidedTrigger = useRef<HTMLButtonElement>(null);
  const selectedWorkspace = workspaces?.find(
    (entry) => entry.id === workspaceId,
  );
  const [starter, setStarter] = useState<SurveyDefinition | null>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const starterQuestion = starter?.pages[0]?.questions[0];
  const starterOptions =
    starterQuestion?.type === "single_choice"
      ? starterQuestion.options
      : undefined;
  const [researchWorkspaceId, setResearchWorkspaceId] = useState("");
  const [studyWorkspaceId, setStudyWorkspaceId] = useState("");
  const canManageStudies =
    researchStudies &&
    institutionalSession &&
    Boolean(workspaceId) &&
    studyWorkspaceId === workspaceId;
  const [offerResearchConsent, setOfferResearchConsent] = useState(false);
  const [ready, setReady] = useState(false);
  const [savedDefinition, setSavedDefinition] =
    useState<SurveyDefinition | null>(null);
  const audience = usePublishAudience(
    savedDefinition ? workspaceId : "",
    token,
    "open",
    !publicCreator,
  );
  const canOfferResearchConsent =
    institutionalSession &&
    researchWorkspaceId === workspaceId &&
    savedDefinition?.pages.every((page) =>
      page.questions.every((question) => question.type === "single_choice"),
    );
  const incompatibleAudience =
    audience.mode === "university" && offerResearchConsent;
  const responseLimit = useResponseLimit(
    savedDefinition && draft ? draft.id : "",
    workspaceId,
    token,
    audience.mode === "open" && !offerResearchConsent,
  );
  const publishBlocked =
    responseLimit.blocked ||
    (audience.mode === "university" && !audience.policyId) ||
    incompatibleAudience ||
    (offerResearchConsent && !canOfferResearchConsent);
  const [previewDefinition, setPreviewDefinition] =
    useState<SurveyDefinition | null>(null);
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const [publicLink, setPublicLink] = useState("");
  const [publicQrSurvey, setPublicQrSurvey] = useState("");
  const [liveVersion, setLiveVersion] = useState<LiveVersion>();
  const [liveMode, setLiveMode] = useState<LiveMode>();
  const [presentations, setPresentations] = useState<
    Partial<Record<LiveMode, LiveVersion & { instance: number }>>
  >({});
  const [roomPresentation, setRoomPresentation] = useState<{
    mode: LiveMode;
    instance: number;
  }>();
  const roomIsMounted =
    roomPresentation !== undefined &&
    presentations[roomPresentation.mode]?.instance ===
      roomPresentation.instance;

  const [recoverableRoom, setRecoverableRoom] = useState<string>();
  const [resumedRoom, setResumedRoom] = useState<string>();
  const [formalPresentation, setFormalPresentation] = useState<{
    publication: FormalPublication;
    surveyId: string;
    instance: number;
  }>();
  const [presentingFormal, setPresentingFormal] = useState(false);
  const [recoverableFormalRoom, setRecoverableFormalRoom] = useState<string>();
  const [resumedFormalRoom, setResumedFormalRoom] = useState<string>();
  const [formalRoomInstance, setFormalRoomInstance] = useState<number>();
  const formalRoomIsMounted =
    formalRoomInstance !== undefined &&
    formalPresentation?.instance === formalRoomInstance;
  const presenting = Boolean(
    liveMode || resumedRoom || presentingFormal || resumedFormalRoom,
  );

  const forgetRoom = useCallback((id: string) => {
    if (rememberedRoom() === id) rememberRoom(null);
    setRecoverableRoom((current) => (current === id ? undefined : current));
  }, []);

  const forgetFormalRoom = useCallback((id: string) => {
    if (rememberedRoom(formalRoomStorageKey) === id)
      rememberRoom(null, formalRoomStorageKey);
    setRecoverableFormalRoom((current) =>
      current === id ? undefined : current,
    );
  }, []);

  function onRoomOpened(id: string, mode: LiveMode, instance: number) {
    rememberRoom(id);
    setRoomPresentation({ mode, instance });
    setRecoverableRoom(undefined);
  }

  useEffect(() => {
    if (!institutionalSession || !liveQuizEnabled || roomIsMounted) return;
    const id = rememberedRoom();
    if (!id) return;
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) {
      forgetRoom(id);
      return;
    }
    const controller = new AbortController();
    async function verifyRoom(id: string) {
      try {
        const response = await fetch("/api/v1/live-sessions/" + id, {
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        });
        if (controller.signal.aborted || rememberedRoom() !== id) return;
        if ([401, 403, 404].includes(response.status)) forgetRoom(id);
        if (!response.ok) return;
        const room = (await response.json()) as LiveSnapshot;
        if (controller.signal.aborted || rememberedRoom() !== id) return;
        if (
          room.id === id &&
          room.quizVersionId &&
          canResumePresentation(room)
        ) {
          setRecoverableRoom(id);
        } else {
          forgetRoom(id);
        }
      } catch {
        // Keep the reference for the next recovery check after a temporary failure.
      }
    }
    void verifyRoom(id);
    return () => controller.abort();
  }, [
    institutionalSession,
    liveQuizEnabled,
    roomPresentation,
    roomIsMounted,
    forgetRoom,
  ]);

  useEffect(() => {
    if (!institutionalSession || !liveQuizEnabled || formalRoomIsMounted)
      return;
    const id = rememberedRoom(formalRoomStorageKey);
    if (!id) return;
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) {
      forgetFormalRoom(id);
      return;
    }
    const controller = new AbortController();
    async function verifyFormalRoom(id: string) {
      const isCurrent = () =>
        !controller.signal.aborted &&
        rememberedRoom(formalRoomStorageKey) === id;
      try {
        const response = await fetch(
          "/api/v1/live-assessments/" + id + "/host",
          {
            credentials: "same-origin",
            cache: "no-store",
            signal: controller.signal,
          },
        );
        if (!isCurrent()) return;
        if ([401, 403, 404].includes(response.status)) forgetFormalRoom(id);
        if (!response.ok) return;
        const room = (await response.json()) as FormalSnapshot;
        if (!isCurrent()) return;
        if (
          room.id === id &&
          room.mode === "formal_assessment" &&
          !room.resultsReleased
        ) {
          setRecoverableFormalRoom(id);
        } else {
          forgetFormalRoom(id);
        }
      } catch {
        // Keep the reference after a temporary failure so reload can retry.
      }
    }
    void verifyFormalRoom(id);
    return () => controller.abort();
  }, [
    institutionalSession,
    liveQuizEnabled,
    formalRoomIsMounted,
    forgetFormalRoom,
  ]);

  const showPresenter: ShowPresenter = (mode, version, trigger) => {
    liveTrigger.current = trigger;
    setPresentations((current) => {
      const previous = current[mode];
      // Returning to an earlier publication can mount a fresh presenter for it.
      const instance =
        previous?.id === version.id
          ? previous.instance
          : (previous?.instance ?? 0) + 1;
      return { ...current, [mode]: { ...version, instance } };
    });
    setLiveMode(mode);
  };

  const liveTrigger = useRef<HTMLButtonElement>(null);
  const workspaceHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const trigger = liveTrigger.current;
    if (!presenting && trigger) {
      (trigger.isConnected ? trigger : workspaceHeading.current)?.focus();
    }
  }, [presenting]);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!universitySignIn && !publicCreatorSignIn) return;
    const controller = new AbortController();
    async function loadBrowserWorkspace() {
      try {
        const options = { token: "", signal: controller.signal };
        const { data: session } = await api<{
          kind: BrowserSessionKind;
          workspaces: Workspace[];
        }>("/browser-session", options);
        const entries = session.workspaces;
        if (controller.signal.aborted) return;
        setBrowserSession(session.kind);
        setWorkspaces(entries);
        setWorkspaceId(
          (
            entries.find((workspace) => workspace.defaultRetentionPolicyId) ??
            entries[0]
          )?.id ?? "",
        );
      } catch {
        // The sign-in entry point remains available after a failed session check.
      }
    }
    void loadBrowserWorkspace();
    return () => controller.abort();
  }, [universitySignIn, publicCreatorSignIn]);

  useEffect(() => {
    if (!institutionalSession || !workspaceId) return;
    const controller = new AbortController();
    api<{ allowed: boolean }>(
      "/workspaces/" + workspaceId + "/tools/research-consent",
      {
        token: "",
        signal: controller.signal,
      },
    ).then(
      ({ data }) => {
        if (!controller.signal.aborted)
          setResearchWorkspaceId(data.allowed ? workspaceId : "");
      },
      () => {},
    );
    return () => controller.abort();
  }, [institutionalSession, workspaceId]);

  useEffect(() => {
    if (!researchStudies || !institutionalSession || !workspaceId) return;
    const controller = new AbortController();
    api<{ allowed: boolean }>(
      "/workspaces/" + workspaceId + "/tools/research-studies",
      { token: "", signal: controller.signal },
    )
      .then(({ data }) => {
        if (!controller.signal.aborted)
          setStudyWorkspaceId(data.allowed ? workspaceId : "");
      })
      .catch(() => {
        if (!controller.signal.aborted) setStudyWorkspaceId("");
      });
    return () => controller.abort();
  }, [researchStudies, institutionalSession, workspaceId]);

  useEffect(() => {
    if (starter) titleInput.current?.focus();
  }, [starter]);
  useEffect(() => {
    if (startingPoint === "returned") guidedTrigger.current?.focus();
  }, [startingPoint]);
  const [guideTopic, setGuideTopic] = useState<string | null>(null);
  const guideTrigger = useRef<HTMLButtonElement>(null);
  const guideButton = useRef<HTMLButtonElement>(null);

  function openGuide(trigger: HTMLButtonElement, topic = "") {
    guideTrigger.current = trigger;
    setGuideTopic(topic);
  }

  function closeGuide() {
    setGuideTopic(null);
    const trigger = guideTrigger.current;
    (trigger?.isConnected ? trigger : guideButton.current)?.focus();
  }

  async function run(operation: () => Promise<void>) {
    setPending(true);
    setError("");
    try {
      await operation();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Request failed");
    } finally {
      setPending(false);
    }
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const credential = String(
      new FormData(event.currentTarget).get("token"),
    ).trim();
    await run(async () => {
      const { data } = await api<Workspace[]>("/workspaces", {
        token: credential,
      });
      setToken(credential);
      setWorkspaces(data);
      setWorkspaceId(
        (
          data.find((workspace) => workspace.defaultRetentionPolicyId) ??
          data[0]
        )?.id ?? "",
      );
    });
  }

  function readSimpleDefinition(form: FormData): SurveyDefinition {
    const field = (name: string) => String(form.get(name) ?? "").trim();
    const title = field("title");
    const questionId = starterQuestion?.id ?? "question";
    const options = [
      {
        code: starterOptions?.[0]?.code ?? "option_1",
        label: field("option1"),
      },
      {
        code: starterOptions?.[1]?.code ?? "option_2",
        label: field("option2"),
      },
    ];
    const questions: Question[] = [
      {
        id: questionId,
        code: starterQuestion?.code ?? "workshop_question",
        title: field("question"),
        required: starterQuestion?.required ?? true,
        ...(questionType === "nps"
          ? { type: "nps" }
          : { type: "single_choice", options }),
      },
    ];
    if (questionType === "single_choice" && followUpWhen) {
      const optionCode = options[followUpWhen === "option_1" ? 0 : 1].code;
      questions.push({
        id: "follow_up",
        code: "workshop_follow_up",
        type: "short_text",
        title: field("followUpQuestion"),
        required: true,
        visibleWhen: { questionId, optionCode },
      });
    }
    return {
      ...starter,
      schemaVersion: "1",
      title,
      pages: [{ ...(starter?.pages[0] ?? { id: "first" }), questions }],
    };
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const definition = guided
      ? readFeedbackDefinition(form)
      : readSimpleDefinition(form);

    setStatus("");
    await run(async () => {
      let current = draft;
      if (!current) {
        const workspace = selectedWorkspace;
        if (!workspace?.defaultRetentionPolicyId)
          throw new Error("Choose a workspace with a retention policy");
        const created = await api<{ id: string }>("/surveys", {
          token,
          method: "POST",
          body: {
            workspaceId,
            title: definition.title,
            privacyMode: "anonymous",
            retentionPolicyId: workspace.defaultRetentionPolicyId,
          },
        });
        if (!created.etag) throw new Error("The draft revision is unavailable");
        current = { id: created.data.id, etag: created.etag };
        setDraft(current);
      }
      const saved = await api<SurveyDefinition>(
        "/surveys/" + current.id + "/draft",
        {
          token,
          method: "PUT",
          headers: { "If-Match": current.etag },
          body: definition,
        },
      );
      if (!saved.etag)
        throw new Error("The saved draft revision is unavailable");
      setDraft({ id: current.id, etag: saved.etag });
      setSavedDefinition(saved.data);
      setPreviewDefinition(null);
      setReady(true);
      setStatus("Draft saved");
    });
  }

  async function publish() {
    if (!draft || !ready || pending || publishBlocked) return;
    await run(async () => {
      const { data } = await api<{ id: string; publicToken: string }>(
        "/surveys/" + draft.id + "/publish",
        {
          token,
          method: "POST",
          headers: { "If-Match": draft.etag },
          body:
            audience.mode === "university"
              ? {
                  eligibilityMode: "university",
                  universityPolicyId: audience.policyId,
                }
              : offerResearchConsent
                ? { researchConsent: "synthetic" }
                : responseLimit.value !== undefined
                  ? { responseLimit: responseLimit.value }
                  : undefined,
        },
      ).catch((error: unknown) => {
        if (audience.mode === "university") audience.refresh();
        if (
          responseLimit.value !== undefined &&
          (error as { status?: number })?.status === 403
        )
          responseLimit.refresh();
        throw error;
      });
      responseLimit.setText("");
      setPublicLink("/respond/" + data.publicToken);
      setPublicQrSurvey(
        audience.mode === "open" && !offerResearchConsent ? draft.id : "",
      );
      const questions = savedDefinition?.pages.flatMap(
        (page) => page.questions,
      );
      const onlyQuestion = questions?.length === 1 ? questions[0] : undefined;
      const live: LiveVersion | undefined =
        audience.mode === "open" &&
        !offerResearchConsent &&
        savedDefinition &&
        questions?.length &&
        questions.every(
          (item) => item.type === "single_choice" && !item.visibleWhen,
        )
          ? {
              id: data.id,
              title: savedDefinition.title,
              ...(gameShowEnabled &&
                onlyQuestion?.type === "single_choice" && {
                  options: onlyQuestion.options,
                }),
            }
          : undefined;
      if (
        live &&
        institutionalSession &&
        liveQuizEnabled &&
        questions &&
        questions.length >= 2
      ) {
        const launch = await api<{ publication: LiveLaunchPublication | null }>(
          "/surveys/" + draft.id + "/live-launch",
          { token },
        ).catch(() => undefined);
        const publication = launch?.data.publication;
        if (publication?.id === data.id && publication.classroomQuestions) {
          live.classroomQuestions = publication.classroomQuestions;
          live.surveyId = draft.id;
        }
      }
      setLiveVersion(live);
      setPreviewDefinition(null);
      setReady(false);
      setStatus("Survey published");
    });
  }

  return (
    <>
      <main className="shell" hidden={presenting}>
        <header className="brand">
          <h1 ref={workspaceHeading} tabIndex={-1}>
            HELPInsights
          </h1>
          <button
            type="button"
            className="secondary"
            aria-controls="creator-user-guide"
            ref={guideButton}
            aria-expanded={guideTopic !== null}
            onClick={(event) => openGuide(event.currentTarget)}
          >
            Open user guide
          </button>
        </header>
        {(workspaces !== null || liveQuizEnabled || syntheticCaseHandoff) && (
          <nav className="actions" aria-label="Workspace navigation">
            {workspaces !== null && (
              <>
                <a href="#create-heading">Create survey</a>
                <a href="#workspace-surveys">Workspace surveys</a>
                {canManageStudies && (
                  <a href="#research-studies">Research studies</a>
                )}
                {!publicCreator && (
                  <a
                    role="link"
                    aria-disabled={savedSurveyWriting}
                    href={
                      savedSurveyWriting
                        ? undefined
                        : "/admin?view=retention" +
                          (draft
                            ? "&survey=" + encodeURIComponent(draft.id)
                            : "") +
                          "#survey-retention"
                    }
                  >
                    Survey retention
                  </a>
                )}
              </>
            )}
            {liveQuizEnabled && (
              <a
                role="link"
                aria-disabled={savedSurveyWriting}
                href={savedSurveyWriting ? undefined : "/live/join"}
              >
                Join a live session
              </a>
            )}
            {liveQuizEnabled && institutionalSession && recoverableRoom && (
              <button
                type="button"
                className="secondary"
                disabled={savedSurveyWriting}
                onClick={(event) => {
                  liveTrigger.current = event.currentTarget;
                  setResumedRoom(recoverableRoom);
                }}
              >
                Resume live presentation
              </button>
            )}
            {liveQuizEnabled &&
              institutionalSession &&
              recoverableFormalRoom && (
                <button
                  type="button"
                  className="secondary"
                  disabled={savedSurveyWriting}
                  onClick={(event) => {
                    liveTrigger.current = event.currentTarget;
                    setResumedFormalRoom(recoverableFormalRoom);
                  }}
                >
                  Resume Formal Assessment
                </button>
              )}
            {syntheticCaseHandoff && !publicCreator && (
              <a
                role="link"
                aria-disabled={savedSurveyWriting}
                href={savedSurveyWriting ? undefined : "/case-handoff"}
              >
                Synthetic case handoff
              </a>
            )}
          </nav>
        )}
        {guideTopic !== null && (
          <UserGuide
            key={guideTopic}
            topicKey={guideTopic}
            onClose={closeGuide}
          />
        )}
        {workspaces === null ? (
          <section
            className="panel compact"
            aria-labelledby="workspace-heading"
          >
            <h2 id="workspace-heading">Open your workspace</h2>
            {universitySignIn && (
              <a href="/auth/university/start">
                Sign in with University account
              </a>
            )}
            {publicCreatorSignIn && (
              <a href="/auth/public/start">
                Sign in as an approved public creator
              </a>
            )}
            {developmentSignIn && (
              <form onSubmit={signIn}>
                <label>
                  Development session token
                  <input
                    autoComplete="off"
                    type="password"
                    name="token"
                    required
                  />
                </label>
                <button disabled={pending}>Open workspace</button>
              </form>
            )}
          </section>
        ) : (
          <section className="panel" aria-labelledby="create-heading">
            <h2 id="create-heading">Create survey</h2>
            {browserSession && (
              <div className="actions">
                {publicCreator && <p>Signed in as a public creator</p>}
                {publicCreator && universitySignIn && (
                  <a href="/auth/university/start">
                    Sign in with University account
                  </a>
                )}
                {institutionalSession && publicCreatorSignIn && (
                  <a href="/auth/public/start">
                    Sign in as an approved public creator
                  </a>
                )}
                <button
                  type="button"
                  disabled={pending || savedSurveyWriting}
                  onClick={() =>
                    void run(() => signOutBrowserSession(browserSession, "/"))
                  }
                >
                  Sign out
                </button>
              </div>
            )}
            <form onSubmit={save} onChange={() => setReady(false)}>
              <label>
                Workspace
                <select
                  value={workspaceId}
                  onChange={(event) => {
                    setQuestionType("single_choice");
                    setFollowUpWhen("");
                    setResearchWorkspaceId("");
                    setStudyWorkspaceId("");
                    setOfferResearchConsent(false);
                    setWorkspaceId(event.target.value);
                  }}
                  disabled={!!draft || pending || savedSurveyWriting}
                  required
                >
                  {!workspaces.length && (
                    <option value="">No workspaces available</option>
                  )}
                  {workspaces.map((workspace) => (
                    <option key={workspace.id} value={workspace.id}>
                      {workspace.name}
                    </option>
                  ))}
                </select>
              </label>
              {!draft &&
                (guided ? (
                  <button
                    type="button"
                    className="secondary"
                    disabled={pending}
                    onClick={() => setStartingPoint("returned")}
                  >
                    Back to simple creation
                  </button>
                ) : (
                  <fieldset>
                    <legend>Guided creation</legend>
                    <p>
                      Start with five questions about clarity, pace and
                      improving the next class.
                    </p>
                    <button
                      type="button"
                      className="secondary"
                      disabled={pending || !workspaceId}
                      ref={guidedTrigger}
                      onClick={() => setStartingPoint("feedback")}
                    >
                      After-class feedback
                    </button>
                  </fieldset>
                ))}
              {startingPoint !== "simple" && (
                <FeedbackFields
                  active={guided}
                  pending={pending}
                  hasRetentionPolicy={
                    !!selectedWorkspace?.defaultRetentionPolicyId
                  }
                />
              )}
              <div hidden={guided}>
                <fieldset className="creator-inputs" disabled={guided}>
                  {!draft && (
                    <TemplateLibrary
                      token={token}
                      workspaceId={workspaceId}
                      pending={pending}
                      run={run}
                      onClone={(copy, definition) => {
                        setDraft(copy);
                        setStarter(definition);
                        setQuestionType("single_choice");
                        setFollowUpWhen("");
                        setSavedDefinition(definition);
                        setReady(true);
                        setStatus("Template copied to a draft");
                      }}
                    />
                  )}
                  <label>
                    Survey title
                    <input
                      key={starter ? "template-title" : "new-title"}
                      ref={titleInput}
                      name="title"
                      maxLength={200}
                      defaultValue={starter?.title}
                      required
                    />
                  </label>
                  {canAuthorNps && (
                    <label>
                      Question type
                      <select
                        value={questionType}
                        onChange={(event) => {
                          setQuestionType(
                            event.target.value === "nps"
                              ? "nps"
                              : "single_choice",
                          );
                          setFollowUpWhen("");
                        }}
                      >
                        <option value="single_choice">Single choice</option>
                        <option value="nps">NPS (0–10)</option>
                      </select>
                    </label>
                  )}
                  <fieldset
                    key={starter ? "template-question" : "new-question"}
                  >
                    <legend>
                      {questionType === "nps"
                        ? "NPS question"
                        : "Single-choice question"}
                    </legend>
                    <label>
                      Question
                      <input
                        name="question"
                        maxLength={300}
                        defaultValue={starterQuestion?.title}
                        required
                      />
                    </label>
                    {questionType === "single_choice" && (
                      <div className="columns">
                        <label>
                          Option 1
                          <input
                            name="option1"
                            maxLength={160}
                            defaultValue={starterOptions?.[0]?.label}
                            required
                          />
                        </label>
                        <label>
                          Option 2
                          <input
                            name="option2"
                            maxLength={160}
                            defaultValue={starterOptions?.[1]?.label}
                            required
                          />
                        </label>
                      </div>
                    )}
                    {questionType === "single_choice" && (
                      <>
                        <div>
                          <label htmlFor="follow-up-condition">
                            Show a follow-up when
                          </label>
                          <select
                            id="follow-up-condition"
                            value={followUpWhen}
                            onChange={(event) =>
                              setFollowUpWhen(event.target.value)
                            }
                          >
                            <option value="">No follow-up</option>
                            <option value="option_1">
                              Option 1 is selected
                            </option>
                            <option value="option_2">
                              Option 2 is selected
                            </option>
                          </select>
                        </div>
                        {followUpWhen && (
                          <label>
                            Follow-up question
                            <input
                              name="followUpQuestion"
                              maxLength={300}
                              required
                            />
                          </label>
                        )}
                      </>
                    )}
                  </fieldset>
                </fieldset>
              </div>
              <div className="actions">
                <button
                  disabled={
                    pending ||
                    !workspaceId ||
                    (guided && !selectedWorkspace?.defaultRetentionPolicyId)
                  }
                >
                  Save draft
                </button>
                <button
                  type="button"
                  className="secondary"
                  ref={previewTrigger}
                  disabled={pending || !savedDefinition}
                  onClick={() => setPreviewDefinition(savedDefinition)}
                >
                  Preview draft
                </button>
              </div>
            </form>
            <PublishAudience audience={audience} disabled={pending} />
            <ResponseLimitField
              limit={responseLimit}
              disabled={pending || !ready}
            />
            {(canOfferResearchConsent || offerResearchConsent) && (
              <label>
                <input
                  type="checkbox"
                  checked={offerResearchConsent}
                  onChange={(event) =>
                    setOfferResearchConsent(event.target.checked)
                  }
                  disabled={
                    pending ||
                    (audience.mode === "university" && !offerResearchConsent)
                  }
                />
                Include synthetic research consent
              </label>
            )}
            {offerResearchConsent && !canOfferResearchConsent && (
              <p>
                Restore a compatible single-choice draft or clear synthetic
                consent before publishing.
              </p>
            )}
            {incompatibleAudience && (
              <p>
                Clear synthetic research consent or choose anyone with the link
                before publishing.
              </p>
            )}
            <div className="actions">
              <button
                type="button"
                className="secondary"
                disabled={!ready || pending || publishBlocked}
                onClick={publish}
              >
                Publish survey
              </button>
            </div>
            {publicLink && (
              <div className="link-row">
                <a
                  role="link"
                  aria-disabled={savedSurveyWriting}
                  href={savedSurveyWriting ? undefined : publicLink}
                >
                  Open respondent link
                </a>
                {draft?.id === publicQrSurvey && (
                  <ShareQr
                    kind="survey"
                    key={publicLink}
                    path={publicLink}
                    disabled={pending || savedSurveyWriting}
                  />
                )}
                {canPresentLive && liveVersion && (
                  <LivePresentationActions
                    version={liveVersion}
                    disabled={pending || savedSurveyWriting}
                    onPresent={showPresenter}
                  />
                )}
              </div>
            )}
          </section>
        )}
        {previewDefinition && (
          <DraftPreview
            definition={previewDefinition}
            onHelp={(button) => openGuide(button, "preview")}
            onClose={() => {
              setPreviewDefinition(null);
              previewTrigger.current?.focus();
            }}
          />
        )}
        {canManageStudies && (
          <ResearchStudies
            key={"research:" + workspaceId}
            workspaceId={workspaceId}
            defaultRetentionPolicyId={
              selectedWorkspace?.defaultRetentionPolicyId
            }
          />
        )}
        {workspaces && workspaceId && !publicCreator && (
          <FeatureCatalogue
            key={"catalogue:" + workspaceId}
            token={token}
            workspaceId={workspaceId}
            onAccessChange={(enabled) => {
              setNpsWorkspaceId(enabled ? workspaceId : null);
              if (!enabled) {
                setQuestionType("single_choice");
                if (questionType === "nps") setReady(false);
              }
            }}
          />
        )}
        {workspaces !== null && workspaceId && (
          <WorkspaceSurveys
            key={"surveys:" + workspaceId}
            workspaceId={workspaceId}
            token={token}
            refreshKey={(draft?.etag ?? "") + publicLink}
            publicCreator={publicCreator}
            syntheticInvitationLinks={syntheticInvitationLinks}
            canAuthorNps={canAuthorNps}
            saving={savedSurveyWriting}
            setSaving={setSavedSurveyWriting}
            onHelp={(button) => openGuide(button, "preview")}
            onCollectionChanged={(surveyId) =>
              setPublicQrSurvey((current) =>
                current === surveyId ? "" : current,
              )
            }
            onPresent={canPresentLive ? showPresenter : undefined}
            onPresentFormal={
              institutionalSession && canPresentLive
                ? (publication, surveyId, trigger) => {
                    liveTrigger.current = trigger;
                    setFormalPresentation((current) => ({
                      publication,
                      surveyId,
                      instance:
                        current?.publication.id === publication.id
                          ? current.instance
                          : (current?.instance ?? 0) + 1,
                    }));
                    setPresentingFormal(true);
                  }
                : undefined
            }
          />
        )}
        {draft && publicLink && (
          <Results key={publicLink} surveyId={draft.id} token={token} />
        )}
        {status && (
          <p className="message" role="status">
            {status}
          </p>
        )}
        {error && (
          <p className="message error" role="alert">
            {error}
          </p>
        )}
      </main>
      {formalPresentation && (
        <FormalPresenter
          key={formalPresentation.instance}
          presentation={{
            publication: formalPresentation.publication,
            surveyId: formalPresentation.surveyId,
            onRoomOpened: (id) => {
              rememberRoom(id, formalRoomStorageKey);
              setFormalRoomInstance(formalPresentation.instance);
              setRecoverableFormalRoom(undefined);
            },
          }}
          hidden={!presentingFormal}
          onReturn={() => setPresentingFormal(false)}
          onRoomUnavailable={forgetFormalRoom}
        />
      )}
      {resumedFormalRoom && (
        <FormalPresenter
          key={resumedFormalRoom}
          presentation={{ roomId: resumedFormalRoom }}
          onReturn={() => setResumedFormalRoom(undefined)}
          onRoomUnavailable={forgetFormalRoom}
        />
      )}
      {resumedRoom && (
        <LiveQuiz
          key={resumedRoom}
          isHost
          prepared={{
            roomId: resumedRoom,
            returnToSurvey: () => setResumedRoom(undefined),
            onRoomUnavailable: forgetRoom,
          }}
        />
      )}
      {(["live_poll", "game_show", "classroom_learning"] as const).map(
        (mode) => {
          const version = presentations[mode];
          return (
            version && (
              <LiveQuiz
                key={mode + ":" + version.instance}
                isHost
                mode={mode}
                hidden={mode !== liveMode}
                prepared={{
                  token,
                  versionId: version.id,
                  surveyId: version.surveyId,
                  title: version.title,
                  options: version.options,
                  gameShowQuestions: version.gameShowQuestions,
                  classroomQuestions: version.classroomQuestions,
                  returnToSurvey: () => setLiveMode(undefined),
                  ...(institutionalSession &&
                    !token && {
                      onRoomOpened: (id: string) =>
                        onRoomOpened(id, mode, version.instance),
                      onRoomUnavailable: forgetRoom,
                    }),
                }}
              />
            )
          );
        },
      )}
    </>
  );
}
