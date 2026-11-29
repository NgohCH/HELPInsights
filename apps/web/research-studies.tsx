import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import { StudyRecords, type SavedStudy } from "./research-studies-records.tsx";
import { StudySetupForm, type StudySetup } from "./research-studies-setup.tsx";

type Summary = Pick<
  SavedStudy,
  "id" | "title" | "workspaceId" | "expiresAt"
> & {
  noticeDue: boolean;
};

export function ResearchStudies({
  workspaceId,
  defaultRetentionPolicyId,
}: {
  workspaceId: string;
  defaultRetentionPolicyId?: string;
}) {
  const path =
    "/workspaces/" + encodeURIComponent(workspaceId) + "/research-studies";
  const [studies, setStudies] = useState<Summary[]>([]);
  const [selected, setSelected] = useState<SavedStudy | null>(null);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const read = useRef<AbortController | null>(null);
  useEffect(() => {
    const request = new AbortController();
    setBusy(true);
    setError("");
    setSelected(null);
    setCreating(false);
    api<{ studies: Summary[] }>(path, { token: "", signal: request.signal })
      .then(({ data }) => {
        if (!request.signal.aborted) setStudies(data.studies);
      })
      .catch((err: Error) => {
        if (!request.signal.aborted) setError(err.message);
      })
      .finally(() => {
        if (!request.signal.aborted) setBusy(false);
      });
    return () => {
      request.abort();
      read.current?.abort();
    };
  }, [path, revision]);
  async function open(id: string) {
    read.current?.abort();
    const request = new AbortController();
    read.current = request;
    setBusy(true);
    setError("");
    try {
      const { data } = await api<SavedStudy>(
        path + "/" + encodeURIComponent(id),
        { token: "", signal: request.signal },
      );
      if (!request.signal.aborted) setSelected(data);
    } catch (err) {
      if (!request.signal.aborted)
        setError(err instanceof Error ? err.message : "Could not open study.");
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }
  async function save(setup: StudySetup) {
    const { data } = await api<SavedStudy>(path, {
      token: "",
      method: "POST",
      body: setup,
    });
    setSelected(data);
    setCreating(false);
  }
  function refresh() {
    setRevision((current) => current + 1);
  }
  return (
    <section
      id="research-studies"
      className="panel results"
      aria-labelledby="research-studies-heading"
    >
      <h2 id="research-studies-heading">Research studies</h2>
      <p>
        Research records are pseudonymous. A study-specific key links
        measurements across waves. Anonymous survey responses are collected
        separately.
      </p>
      {creating ? (
        <StudySetupForm
          workspaceId={workspaceId}
          retentionPolicyId={defaultRetentionPolicyId ?? ""}
          onSave={save}
          onCancel={() => setCreating(false)}
        />
      ) : selected ? (
        <StudyRecords
          key={selected.id}
          study={selected}
          path={path + "/" + encodeURIComponent(selected.id)}
          onDispose={refresh}
          onBack={refresh}
        />
      ) : (
        <>
          {busy && <p>Loading studies…</p>}
          {error && (
            <p className="message error" role="alert">
              {error}
            </p>
          )}
          {!busy && !error && (
            <>
              {!studies.length && <p>No studies in this workspace.</p>}
              {!!studies.length && (
                <ul>
                  {studies.map((study) => (
                    <li key={study.id}>
                      {study.noticeDue && (
                        <p>
                          Download an authorised copy before the study expires
                          on{" "}
                          <time dateTime={study.expiresAt}>
                            {new Date(study.expiresAt).toLocaleString()}
                          </time>
                          .
                        </p>
                      )}
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => void open(study.id)}
                      >
                        Open {study.title}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <button type="button" onClick={() => setCreating(true)}>
                New study
              </button>
            </>
          )}
          {error && (
            <button className="secondary" type="button" onClick={refresh}>
              Refresh studies
            </button>
          )}
        </>
      )}
    </section>
  );
}
