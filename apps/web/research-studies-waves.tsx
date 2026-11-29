import { useEffect, useState } from "react";
import { api } from "./api.ts";

type Survey = { id: string; title: string; status: string };
type Version = { id: string; version: number };
export type InstrumentItem = {
  code: string;
  label: string;
  type: "number" | "rating" | "nps";
};
type ReportItems = (wave: string, items: InstrumentItem[]) => void;

function WaveEditor({
  index,
  name,
  surveys,
  workspaceId,
  reportItems,
}: {
  index: number;
  name: string;
  surveys: Survey[];
  workspaceId: string;
  reportItems: ReportItems;
}) {
  const [surveyId, selectSurvey] = useState("");
  const [versions, setVersions] = useState<Version[]>([]);
  const [versionId, setVersion] = useState("");
  const [instrumentError, setInstrumentError] = useState("");
  useEffect(() => {
    if (!versionId) return;
    const controller = new AbortController();
    api<{ items: InstrumentItem[] }>(
      "/workspaces/" + workspaceId + "/research-instruments/" + versionId,
      { token: "", signal: controller.signal },
    )
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        reportItems(name, data.items);
        if (!data.items.length)
          setInstrumentError(
            "This version has no eligible measurement questions.",
          );
      })
      .catch((failure: Error) => {
        if (!controller.signal.aborted)
          setInstrumentError(
            "status" in failure && failure.status === 404
              ? "Choose an open-link publication without a response limit or survey consent gate."
              : failure.message,
          );
      });
    return () => controller.abort();
  }, [name, versionId, workspaceId, reportItems]);
  function chooseVersion(value: string) {
    setInstrumentError("");
    reportItems(name, []);
    setVersion(value);
  }
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!surveyId) return;
    const request = new AbortController();
    setLoading(true);
    api<Version[]>("/surveys/" + surveyId + "/versions", {
      token: "",
      signal: request.signal,
    })
      .then(({ data }) => {
        if (!request.signal.aborted) setVersions(data);
      })
      .catch((failure: Error) => {
        if (!request.signal.aborted) setError(failure.message);
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [surveyId]);
  return (
    <fieldset>
      <legend>Wave {index + 1}</legend>
      <label>
        Wave label
        <input name={name + "-label"} required />
      </label>
      <label>
        Source survey
        <select
          value={surveyId}
          required
          onChange={(e) => {
            setVersions([]);
            setError("");
            setLoading(false);
            chooseVersion("");
            selectSurvey(e.target.value);
          }}
        >
          <option value="">Choose a survey</option>
          {surveys.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>
      </label>
      <label>
        Published version
        <select
          key={surveyId}
          name={name + "-version"}
          value={versionId}
          onChange={(e) => chooseVersion(e.target.value)}
          required
        >
          <option value="">
            {loading ? "Loading versions…" : "Choose a version"}
          </option>
          {versions.map((v) => (
            <option key={v.id} value={v.id}>
              Version {v.version}
            </option>
          ))}
        </select>
      </label>
      {surveyId && !loading && !error && versions.length === 0 && (
        <p>This survey has no published versions.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {instrumentError && <p role="alert">{instrumentError}</p>}
    </fieldset>
  );
}

export function StudyWaves({
  workspaceId,
  waves,
  setWaves,
  reportItems,
}: {
  workspaceId: string;
  waves: string[];
  setWaves: (next: string[]) => void;
  reportItems: ReportItems;
}) {
  const [surveys, setSurveys] = useState<Survey[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const request = new AbortController();
    async function load() {
      const all: Survey[] = [];
      let cursor: string | null = null;
      do {
        const query = new URLSearchParams({ workspaceId });
        if (cursor) query.set("cursor", cursor);
        const page: { data: { items: Survey[]; nextCursor: string | null } } =
          await api("/surveys?" + query, { token: "", signal: request.signal });
        all.push(...page.data.items.filter((s) => s.status === "published"));
        cursor = page.data.nextCursor;
      } while (cursor && !request.signal.aborted);
      if (!request.signal.aborted) setSurveys(all);
    }
    load()
      .catch((failure: Error) => {
        if (!request.signal.aborted) setError(failure.message);
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [workspaceId]);
  return (
    <fieldset>
      <legend>Study waves</legend>
      {loading && <p>Loading workspace surveys…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && !error && !surveys.length && (
        <p>Publish a workspace survey before creating a study.</p>
      )}
      {waves.map((key, i) => (
        <div key={key}>
          <WaveEditor
            name={key}
            index={i}
            surveys={surveys}
            workspaceId={workspaceId}
            reportItems={reportItems}
          />
          {waves.length > 1 && (
            <button
              className="secondary"
              type="button"
              onClick={() => setWaves(waves.filter((value) => value !== key))}
            >
              Remove wave {i + 1}
            </button>
          )}
        </div>
      ))}
      <button
        className="secondary"
        type="button"
        onClick={() => setWaves([...waves, crypto.randomUUID()])}
      >
        Add wave
      </button>
    </fieldset>
  );
}
