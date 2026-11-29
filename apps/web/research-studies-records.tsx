import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "./api.ts";
import { waveNumberInput, type WaveItemTypes } from "./research-wave-input.ts";
import type { StudySetup } from "./research-studies-setup.tsx";

export type SavedStudy = StudySetup & {
  id: string;
  workspaceId: string;
  expiresAt: string;
  waveItemTypes: WaveItemTypes;
};
type Operation =
  "assign" | "link" | "record" | "withdraw" | "export" | "dispose";

function ParticipantCode() {
  return (
    <label>
      External participant code
      <input
        name="participantCode"
        type="password"
        required
        autoComplete="off"
        minLength={32}
        maxLength={64}
        pattern="[A-Za-z0-9_\-]{32,64}"
        aria-describedby="study-code-help"
      />
    </label>
  );
}
export function StudyRecords({
  study,
  path,
  onDispose,
  onBack,
}: {
  study: SavedStudy;
  path: string;
  onDispose: () => void;
  onBack: () => void;
}) {
  const [pending, setPending] = useState<Operation | null>(null);
  const [selectedWave, setSelectedWave] = useState(study.waves[0].wave);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [disposalOpen, setDisposalOpen] = useState(false);
  const [participantLink, setParticipantLink] = useState("");
  const downloadRequest = useRef<AbortController | null>(null);
  useEffect(() => () => downloadRequest.current?.abort(), []);
  async function run(operation: Operation, work: () => Promise<string>) {
    if (pending) return;
    setPending(operation);
    setError("");
    setNotice("");
    try {
      setNotice(await work());
    } catch (failure) {
      if (operation === "export" && downloadRequest.current?.signal.aborted) {
        setNotice("Stopped waiting for the study export.");
        return;
      }
      setError(
        failure instanceof Error ? failure.message : "Study request failed.",
      );
    } finally {
      if (operation === "export") downloadRequest.current = null;
      setPending(null);
    }
  }
  function enter(
    event: FormEvent<HTMLFormElement>,
    operation: "assign" | "link" | "record" | "withdraw",
  ) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const participantCode = String(data.get("participantCode"));
    setParticipantLink("");
    void run(operation, async () => {
      if (operation === "link") {
        const { data } = await api<{ path: string }>(
          path + "/participant-links",
          { token: "", method: "POST", body: { participantCode } },
        );
        const full = new URL(data.path, window.location.origin);
        if (
          full.origin !== window.location.origin ||
          full.pathname !== "/study/participate" ||
          !full.hash
        )
          throw new Error("The study link could not be displayed.");
        setParticipantLink(full.href);
        form.reset();
        return "Participant link issued.";
      }
      if (operation === "withdraw") {
        await api(path + "/withdrawals", {
          token: "",
          method: "POST",
          body: { participantCode },
        });
        form.reset();
        return "Participant withdrawn. Further collection has stopped and their wave records are excluded from exports. An approved hold can postpone erasure.";
      }
      if (operation === "assign") {
        const { data } = await api<{ assignedArm: string }>(
          path + "/participants",
          { token: "", method: "POST", body: { participantCode } },
        );
        form.reset();
        return "Assigned arm: " + data.assignedArm;
      }
      const wave = Number(data.get("wave"));
      const answers = Object.fromEntries(
        study.items.map((item) => {
          const raw = String(data.get("answer-" + item.code) ?? "");
          return [item.code, raw === "" ? null : Number(raw)];
        }),
      );
      const { data: result } = await api<{ assignedArm: string }>(
        path + "/records",
        { token: "", method: "POST", body: { participantCode, wave, answers } },
      );
      form.reset();
      setSelectedWave(study.waves[0].wave);
      return "Wave " + wave + " saved. Assigned arm: " + result.assignedArm;
    });
  }
  async function download() {
    await run("export", async () => {
      const controller = new AbortController();
      downloadRequest.current = controller;
      const signal = controller.signal;
      const jobs = path + "/export-jobs";
      type Job = {
        id: string;
        status: string;
        expiresAt: string;
        downloadUrl: string | null;
      };
      const { data: queued } = await api<Job>(jobs, {
        token: "",
        method: "POST",
        signal,
      });
      setNotice("Preparing study export.");
      let job = queued;
      while (
        job.status === "queued" &&
        Date.now() < Date.parse(queued.expiresAt)
      ) {
        await new Promise((resolve) => window.setTimeout(resolve, 400));
        signal.throwIfAborted();
        job = (await api<Job>(jobs + "/" + queued.id, { token: "", signal }))
          .data;
      }
      if (job.status === "too_large")
        throw new Error("The study exceeds the research export size limit.");
      if (job.status !== "completed" || !job.downloadUrl)
        throw new Error(
          "This study export is unavailable. Request a new export.",
        );
      const response = await fetch(job.downloadUrl, {
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok)
        throw new Error(
          "The study export could not be downloaded (" + response.status + ").",
        );
      if (!response.headers.get("content-type")?.includes("application/zip"))
        throw new Error("The study export was not a ZIP archive.");
      const blob = await response.blob();
      controller.signal.throwIfAborted();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "research-" + study.id + ".zip";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      return "Study export ready.";
    });
  }
  const expired = Date.parse(study.expiresAt) <= Date.now();
  return (
    <div className="research-study-view">
      <button
        type="button"
        className="secondary"
        disabled={!!pending}
        onClick={onBack}
      >
        Back to studies
      </button>
      <h3>{study.title}</h3>
      <dl>
        <dt>External clearance</dt>
        <dd>{study.clearanceReference}</dd>
        {study.consentVersionReference && (
          <>
            <dt>External consent version reference</dt>
            <dd>{study.consentVersionReference}</dd>
          </>
        )}
        {study.instrumentRightsReference && (
          <>
            <dt>Instrument rights reference</dt>
            <dd>{study.instrumentRightsReference}</dd>
          </>
        )}
        <dt>Study retention period</dt>
        <dd>
          {study.retentionDays} {study.retentionDays === 1 ? "day" : "days"}
        </dd>
        <dt>Retention ends</dt>
        <dd>
          <time dateTime={study.expiresAt}>
            {new Date(study.expiresAt).toLocaleString()}
          </time>
        </dd>
        <dt>Assignment arms</dt>
        <dd>{study.arms.join(", ")}</dd>
      </dl>
      <details>
        <summary>Study design and pinned versions</summary>
        <ol>
          {study.waves.map((w) => (
            <li key={w.wave}>
              Wave {w.wave} · {w.label} · Published version{" "}
              <code>{w.surveyVersionId}</code>
            </li>
          ))}
        </ol>
        <ul>
          {study.items.map((item) => (
            <li key={item.code}>
              {item.label} ({item.code}), {item.min} to {item.max},{" "}
              {item.measure ?? (item.valueLabels ? "ordinal" : "scale")}
            </li>
          ))}
        </ul>
        {study.scales.map((s) => (
          <p key={s.code}>
            {s.label} ({s.code}) · {s.method} · Minimum answered {s.minAnswered}{" "}
            ·{" "}
            {s.items
              .map((it) => it.code + (it.reverse ? " (reversed)" : ""))
              .join(", ")}
          </p>
        ))}
      </details>
      <p id="study-code-help">
        Use the 32–64 character opaque code issued by your approved external
        process. Enter the same code for repeat waves. Keep the participant
        identity key outside HELPInsights.
      </p>
      <form
        aria-label="Assign participant"
        onSubmit={(e) => enter(e, "assign")}
      >
        <fieldset disabled={!!pending || expired}>
          <legend>Assign participant</legend>
          <ParticipantCode />
          <button>Assign participant</button>
        </fieldset>
      </form>
      <form
        aria-label="Participant link"
        onSubmit={(e) => enter(e, "link")}
        onChange={() => {
          if (participantLink) setParticipantLink("");
        }}
      >
        <fieldset disabled={!!pending || expired}>
          <legend>Participant link</legend>
          <p>
            Share this private link directly with the participant. Issuing a new
            link invalidates their previous link.
          </p>
          <ParticipantCode />
          <button>Issue participant link</button>
          {participantLink && (
            <>
              <label>
                Private participant link
                <input
                  type="text"
                  readOnly
                  value={participantLink}
                  onFocus={(e) => e.currentTarget.select()}
                />
              </label>
              <a
                href={participantLink}
                target="_blank"
                rel="noreferrer"
                referrerPolicy="no-referrer"
              >
                Open participant form
              </a>
              <button
                type="button"
                className="secondary"
                onClick={() => setParticipantLink("")}
              >
                Hide link
              </button>
            </>
          )}
        </fieldset>
      </form>
      <form aria-label="Record a wave" onSubmit={(e) => enter(e, "record")}>
        <fieldset disabled={!!pending || expired}>
          <legend>Record a wave</legend>
          <ParticipantCode />
          <label>
            Study wave
            <select
              name="wave"
              value={selectedWave}
              onChange={(e) => setSelectedWave(Number(e.target.value))}
            >
              {study.waves.map((w) => (
                <option key={w.wave} value={w.wave}>
                  {w.wave} · {w.label}
                </option>
              ))}
            </select>
          </label>
          <p>Leave an unanswered item blank. A saved wave record is fixed.</p>
          {study.items.map((item) => (
            <label key={selectedWave + "-" + item.code}>
              {item.label}
              <input
                type="number"
                name={"answer-" + item.code}
                {...waveNumberInput(item, selectedWave, study.waveItemTypes)}
                placeholder={item.min + " to " + item.max}
              />
              {item.valueLabels && (
                <small>
                  {Object.entries(item.valueLabels)
                    .map(([v, label]) => v + " = " + label)
                    .join(", ")}
                </small>
              )}
            </label>
          ))}
          <button>Save wave record</button>
        </fieldset>
      </form>
      <button
        type="button"
        className="secondary"
        disabled={!!pending || expired}
        onClick={() => void download()}
      >
        Download study export
      </button>
      {pending === "export" && (
        <button
          type="button"
          className="secondary"
          onClick={() => downloadRequest.current?.abort()}
        >
          Cancel export wait
        </button>
      )}
      <form
        aria-label="Withdraw participant"
        onSubmit={(e) => enter(e, "withdraw")}
      >
        <fieldset disabled={!!pending}>
          <legend>Withdraw participant</legend>
          <p>
            Withdrawal stops further collection under this code and immediately
            excludes the participant’s observations from new exports across all
            waves. An approved hold can postpone erasure.
          </p>
          <ParticipantCode />
          <label className="classroom-scoring">
            <input type="checkbox" required />
            Confirm withdrawal of all waves
          </label>
          <button>Withdraw participant</button>
        </fieldset>
      </form>
      {expired && (
        <section aria-label="Expired study">
          <h4>Study retention period ended</h4>
          <p>
            Disposal permanently removes this study and its records. Active
            holds protect linked publications.
          </p>
          {!disposalOpen ? (
            <button
              type="button"
              className="secondary"
              onClick={() => setDisposalOpen(true)}
            >
              Review study disposal
            </button>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void run("dispose", async () => {
                  await api(path + "/dispose", { token: "", method: "POST" });
                  onDispose();
                  return "Study disposed.";
                });
              }}
            >
              <label className="classroom-scoring">
                <input type="checkbox" required />
                Confirm permanent study disposal
              </label>
              <div className="actions">
                <button disabled={!!pending}>Dispose of study</button>
                <button
                  className="secondary"
                  disabled={!!pending}
                  type="button"
                  onClick={() => setDisposalOpen(false)}
                >
                  Cancel disposal
                </button>
              </div>
            </form>
          )}
        </section>
      )}
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
      <p className="message" role="status">
        {notice}
      </p>
    </div>
  );
}
