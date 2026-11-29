import { useCallback, useEffect, useRef, useState } from "react";
import type { SurveyDefinition } from "../../packages/survey-runtime/definition.ts";
import { api } from "./api.ts";
import { DraftPreview } from "./draft-preview.tsx";
import type { LiveLaunchPublication } from "../api/live-quiz.ts";
import type { FormalPublication } from "./live-formal-assessment.tsx";
import { LivePresentationActions, type ShowPresenter } from "./live-quiz.tsx";
import { Results } from "./results.tsx";
import { SavedDraftEditor } from "./saved-draft-editor.tsx";
import { SavedPublication, type NewPublication } from "./saved-publication.tsx";
import { SavedInvitation } from "./survey-invitation.tsx";
import { ShareQr } from "./share-qr.tsx";

type SurveySummary = {
  id: string;
  workspaceId: string;
  title: string;
  status: "draft" | "published" | "closed";
  retentionNotice?: { expiryAt: string; protectedUntil: string | null };
};
type SurveyDetails = SurveySummary & {
  draft: SurveyDefinition | null;
  canEdit: boolean;
  canViewResults: boolean;
};
type SurveyList = { items: SurveySummary[]; nextCursor: string | null };
type Version = Omit<NewPublication, "publicToken">;
type ShowFormalPresenter = (
  publication: FormalPublication,
  surveyId: string,
  trigger: HTMLButtonElement,
) => void;
const statusLabel = {
  draft: "Draft",
  published: "Published",
  closed: "Closed",
};

export function WorkspaceSurveys({
  workspaceId,
  token,
  refreshKey,
  publicCreator,
  syntheticInvitationLinks,
  canAuthorNps,
  saving,
  setSaving,
  onHelp,
  onPresent,
  onPresentFormal,
  onCollectionChanged,
}: {
  workspaceId: string;
  token: string;
  refreshKey?: string;
  publicCreator: boolean;
  syntheticInvitationLinks: boolean;
  canAuthorNps: boolean;
  saving: boolean;
  setSaving: (value: boolean) => void;
  onHelp: (button: HTMLButtonElement) => void;
  onPresent?: ShowPresenter;
  onPresentFormal?: ShowFormalPresenter;
  onCollectionChanged: (surveyId: string) => void;
}) {
  const [catalogue, setCatalogue] = useState<SurveyList | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const load = useCallback(
    async (cursor?: string) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      const query = new URLSearchParams({ workspaceId });
      if (cursor) query.set("cursor", cursor);
      setLoading(true);
      setError("");
      try {
        const { data } = await api<SurveyList>("/surveys?" + query.toString(), {
          token,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setCatalogue((current) =>
          cursor && current
            ? { ...data, items: [...current.items, ...data.items] }
            : data,
        );
      } catch (failure) {
        if (!controller.signal.aborted)
          setError(
            failure instanceof Error
              ? failure.message
              : "Could not load surveys",
          );
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [workspaceId, token],
  );

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load, refreshKey]);

  return (
    <section
      id="workspace-surveys"
      className="panel results"
      aria-labelledby="workspace-surveys-heading"
    >
      <h2 id="workspace-surveys-heading" ref={heading} tabIndex={-1}>
        Workspace surveys
      </h2>
      <div aria-live="polite">
        {loading && <p>Loading surveys…</p>}
        {!loading && !error && catalogue?.items.length === 0 && (
          <p>There are no surveys in this workspace yet.</p>
        )}
      </div>
      {!!catalogue?.items.length && (
        <ul>
          {catalogue.items.map((survey) => (
            <li key={survey.id}>
              <button
                className="secondary"
                type="button"
                disabled={editing || saving}
                onClick={(event) => {
                  trigger.current = event.currentTarget;
                  setSelectedId(survey.id);
                }}
              >
                Open {survey.title}
              </button>{" "}
              <span>{statusLabel[survey.status]}</span>
              {survey.retentionNotice && (
                <section aria-label={`Retention notice for ${survey.title}`}>
                  <p>
                    Retention period ends{" "}
                    <time dateTime={survey.retentionNotice.expiryAt}>
                      {new Date(
                        survey.retentionNotice.expiryAt,
                      ).toLocaleString()}
                    </time>
                    .
                  </p>
                  {survey.retentionNotice.protectedUntil && (
                    <p>
                      A hold protects this survey until{" "}
                      <time dateTime={survey.retentionNotice.protectedUntil}>
                        {new Date(
                          survey.retentionNotice.protectedUntil,
                        ).toLocaleString()}
                      </time>
                      .
                    </p>
                  )}
                  <button
                    type="button"
                    className="secondary"
                    disabled={editing || saving}
                    onClick={(event) => {
                      trigger.current = event.currentTarget;
                      setSelectedId(survey.id);
                    }}
                  >
                    Review survey and export
                  </button>
                </section>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="actions">
        <button
          className="secondary"
          type="button"
          disabled={loading || saving}
          onClick={() => void load()}
        >
          Refresh surveys
        </button>
        {catalogue?.nextCursor && (
          <button
            className="secondary"
            type="button"
            disabled={loading || saving}
            onClick={() => void load(catalogue.nextCursor!)}
          >
            Load more surveys
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="message error">
          {error}
        </p>
      )}
      {selectedId && (
        <SavedSurvey
          key={selectedId}
          surveyId={selectedId}
          workspaceId={workspaceId}
          token={token}
          editing={editing}
          setEditing={setEditing}
          publicCreator={publicCreator}
          syntheticInvitationLinks={syntheticInvitationLinks}
          canAuthorNps={canAuthorNps}
          saving={saving}
          setSaving={setSaving}
          onHelp={onHelp}
          onPresent={onPresent}
          onPresentFormal={onPresentFormal}
          onCollectionChanged={onCollectionChanged}
          onSave={(saved) =>
            setCatalogue(
              (current) =>
                current && {
                  ...current,
                  items: current.items.map((entry) =>
                    entry.id === saved.id
                      ? { ...entry, title: saved.title, status: saved.status }
                      : entry,
                  ),
                },
            )
          }
          onClose={() => {
            setSelectedId("");
            const button = trigger.current;
            (button?.isConnected ? button : heading.current)?.focus();
          }}
        />
      )}
    </section>
  );
}

function SavedSurvey({
  surveyId,
  workspaceId,
  token,
  editing,
  setEditing,
  publicCreator,
  syntheticInvitationLinks,
  canAuthorNps,
  saving,
  setSaving,
  onHelp,
  onPresent,
  onPresentFormal,
  onCollectionChanged,
  onSave,
  onClose,
}: {
  surveyId: string;
  workspaceId: string;
  token: string;
  editing: boolean;
  setEditing: (editing: boolean) => void;
  publicCreator: boolean;
  syntheticInvitationLinks: boolean;
  canAuthorNps: boolean;
  saving: boolean;
  setSaving: (value: boolean) => void;
  onHelp: (button: HTMLButtonElement) => void;
  onPresent?: ShowPresenter;
  onPresentFormal?: ShowFormalPresenter;
  onCollectionChanged: (surveyId: string) => void;
  onSave: (survey: SurveySummary) => void;
  onClose: () => void;
}) {
  const [record, setRecord] = useState<{
    survey: SurveyDetails;
    etag: string | null;
    versions: Version[];
  } | null>(null);
  const [livePublication, setLivePublication] =
    useState<LiveLaunchPublication | null>(null);
  const [formalPublication, setFormalPublication] =
    useState<FormalPublication | null>(null);
  const [reload, setReload] = useState(0);
  const [preview, setPreview] = useState(false);
  const [publicationNotice, setPublicationNotice] = useState<{
    message: string;
    path?: string;
    publicShare?: boolean;
  } | null>(null);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const endpoint = "/surveys/" + surveyId;
  const draft = record?.survey.draft;
  const etag = record?.etag;
  const latestVersion =
    record?.survey.canEdit && record.survey.status === "published"
      ? record.versions[0]?.id
      : undefined;
  const canIssueInvitation =
    syntheticInvitationLinks &&
    !publicCreator &&
    latestVersion &&
    record?.versions[0]?.eligibilityMode === "invitation";
  const latestLiveVersion = onPresent ? latestVersion : undefined;
  const latestFormalVersion = onPresentFormal ? latestVersion : undefined;

  useEffect(() => {
    const controller = new AbortController();
    const options = { token, signal: controller.signal };
    Promise.all([
      api<SurveyDetails>(endpoint, options),
      api<Version[]>(endpoint + "/versions", options),
    ]).then(
      ([{ data: survey, etag }, { data: versions }]) => {
        if (controller.signal.aborted) return;
        if (survey.workspaceId !== workspaceId) {
          setError("This survey is unavailable in the selected workspace.");
          return;
        }
        setRecord({ survey, etag, versions });
      },
      (failure: unknown) => {
        if (!controller.signal.aborted)
          setError(
            failure instanceof Error
              ? failure.message
              : "Could not open the survey",
          );
      },
    );
    return () => controller.abort();
  }, [endpoint, reload, token, workspaceId]);

  useEffect(() => {
    setLivePublication(null);
    if (!latestLiveVersion) return;
    const controller = new AbortController();
    api<{ publication: LiveLaunchPublication | null }>(
      endpoint + "/live-launch",
      {
        token,
        signal: controller.signal,
      },
    ).then(
      ({ data }) => {
        if (!controller.signal.aborted) setLivePublication(data.publication);
      },
      () => {},
    );
    return () => controller.abort();
  }, [endpoint, latestLiveVersion, token]);

  useEffect(() => {
    setFormalPublication(null);
    if (!latestFormalVersion) return;
    const controller = new AbortController();
    api<{ publication: FormalPublication | null }>(
      endpoint + "/formal-assessment-launch",
      {
        token: "",
        signal: controller.signal,
      },
    ).then(
      ({ data }) => {
        if (!controller.signal.aborted) setFormalPublication(data.publication);
      },
      () => {},
    );
    return () => controller.abort();
  }, [endpoint, latestFormalVersion]);

  useEffect(() => {
    heading.current?.focus();
  }, [record?.survey.id]);

  async function save(updated: SurveyDefinition) {
    if (!record?.survey.draft || !etag || saving || !record.survey.canEdit)
      return;
    setSaving(true);
    setError("");
    try {
      const saved = await api<SurveyDefinition>(endpoint + "/draft", {
        token,
        method: "PUT",
        headers: { "If-Match": etag },
        body: updated,
      });
      const survey = {
        ...record.survey,
        title: saved.data.title,
        draft: saved.data,
      };
      setRecord({ ...record, survey, etag: saved.etag });
      onSave(survey);
      setEditing(false);
      heading.current?.focus();
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Could not save the draft",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="report" aria-label="Saved survey details">
      <h3 ref={heading} tabIndex={-1}>
        {record?.survey.title ?? "Saved survey"}
      </h3>
      {!record && !error && <p aria-live="polite">Loading survey…</p>}
      {!editing && (
        <div className="actions">
          {draft && (
            <button
              className="secondary"
              type="button"
              ref={previewTrigger}
              disabled={saving}
              onClick={() => setPreview(true)}
            >
              Preview saved draft
            </button>
          )}
          {draft && etag && record?.survey.canEdit && (
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setError("");
                setPreview(false);
                setEditing(true);
              }}
            >
              Edit saved draft
            </button>
          )}
          <button
            type="button"
            className="secondary"
            disabled={saving || (!record && !error)}
            onClick={() => {
              setRecord(null);
              setPublicationNotice(null);
              setError("");
              setPreview(false);
              setReload((value) => value + 1);
            }}
          >
            Reload saved survey
          </button>
          <button
            type="button"
            className="secondary"
            disabled={saving}
            onClick={onClose}
          >
            Close saved survey
          </button>
        </div>
      )}
      {record && !draft && <p>This survey has no saved draft content yet.</p>}
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
      {!editing && !preview && draft && etag && record?.survey.canEdit && (
        <SavedPublication
          key={JSON.stringify([endpoint, workspaceId, publicCreator, token])}
          endpoint={endpoint}
          workspaceId={workspaceId}
          token={token}
          publicCreator={publicCreator}
          syntheticInvitations={syntheticInvitationLinks}
          etag={etag}
          hasQuestions={draft.pages.some((page) => page.questions.length > 0)}
          acceptingResponses={record.survey.status === "published"}
          saving={saving}
          setSaving={setSaving}
          onPublished={({ publicToken, ...version }, publicShare) => {
            const survey = { ...record.survey, status: "published" as const };
            setRecord({
              ...record,
              survey,
              versions: [version, ...record.versions],
            });
            setPublicationNotice({
              message: "Saved survey published",
              publicShare,
              path: publicToken ? "/respond/" + publicToken : undefined,
            });
            onCollectionChanged(surveyId);
            onSave(survey);
            heading.current?.focus();
          }}
          onEnded={() => {
            const survey = {
              ...record.survey,
              status: "closed" as const,
              canEdit: false,
            };
            setRecord({ ...record, survey });
            setPublicationNotice({ message: "Response collection ended" });
            onCollectionChanged(surveyId);
            onSave(survey);
            heading.current?.focus();
          }}
          onError={setError}
        />
      )}
      {!editing && !preview && canIssueInvitation && (
        <SavedInvitation
          key={latestVersion}
          endpoint={endpoint}
          versionId={latestVersion}
          token={token}
          saving={saving}
          setSaving={setSaving}
          onError={setError}
        />
      )}
      {!editing &&
        !preview &&
        onPresent &&
        livePublication &&
        livePublication.id === latestLiveVersion && (
          <LivePresentationActions
            version={{
              id: livePublication.id,
              title: livePublication.title,
              options: livePublication.gameShowOptions,
              gameShowQuestions: livePublication.gameShowQuestions,
              classroomQuestions: livePublication.classroomQuestions,
              surveyId,
            }}
            disabled={saving}
            onPresent={onPresent}
          />
        )}
      {!editing &&
        !preview &&
        onPresentFormal &&
        formalPublication &&
        formalPublication.id === latestFormalVersion && (
          <div className="actions">
            <button
              className="secondary"
              type="button"
              disabled={saving}
              onClick={(event) =>
                onPresentFormal(
                  formalPublication,
                  surveyId,
                  event.currentTarget,
                )
              }
            >
              Present Formal Assessment
            </button>
          </div>
        )}
      {publicationNotice && (
        <>
          <p className="message" role="status">
            {publicationNotice.message}
          </p>
          {publicationNotice.path && (
            <a
              role="link"
              aria-disabled={saving}
              href={saving ? undefined : publicationNotice.path}
            >
              Open new respondent link
            </a>
          )}
          {publicationNotice.path && publicationNotice.publicShare && (
            <ShareQr
              kind="survey"
              key={publicationNotice.path}
              path={publicationNotice.path}
              disabled={saving}
            />
          )}
        </>
      )}
      {editing && draft && (
        <SavedDraftEditor
          initial={draft}
          canAuthorNps={canAuthorNps}
          saving={saving}
          onSave={save}
          onCancel={() => {
            setError("");
            setEditing(false);
            heading.current?.focus();
          }}
        />
      )}
      {preview && draft && (
        <DraftPreview
          definition={draft}
          onHelp={onHelp}
          onClose={() => {
            setPreview(false);
            previewTrigger.current?.focus();
          }}
        />
      )}
      {record && (
        <>
          <h4>Publication history</h4>
          {record.versions.length ? (
            <ol>
              {record.versions.map((version) => (
                <li key={version.id}>
                  <span>Version {version.version}</span>{" "}
                  <time dateTime={version.publishedAt}>
                    {new Date(version.publishedAt).toLocaleString()}
                  </time>
                </li>
              ))}
            </ol>
          ) : (
            <p>No published versions yet.</p>
          )}
          {record.versions.length > 0 && record.survey.canViewResults && (
            <Results
              surveyId={surveyId}
              token={token}
              versions={record.versions}
            />
          )}
        </>
      )}
    </section>
  );
}
