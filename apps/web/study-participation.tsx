import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api.ts";
import { waveNumberInput, type WaveItemTypes } from "./research-wave-input.ts";

type StudyForm = {
  title: string;
  waveItemTypes: WaveItemTypes;
  items: {
    code: string;
    label: string;
    min: number;
    max: number;
    valueLabels?: Record<string, string>;
  }[];
  waves: { wave: number; label: string; completed: boolean }[];
};
export function takeStudyLink() {
  const link = /^#([A-Za-z0-9_-]{43})$/.exec(location.hash)?.[1] ?? "";
  if (location.hash || location.search)
    history.replaceState(history.state, "", "/study/participate");
  return link;
}
export function StudyParticipation({ link }: { link: string }) {
  const [study, setStudy] = useState<StudyForm>();
  const [wave, setWave] = useState(0);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    if (!link) {
      setError("This study link is unavailable.");
      return;
    }
    api<StudyForm>("/study-participation", {
      method: "POST",
      body: { link },
      signal: controller.signal,
    })
      .then(({ data }) => {
        if (!controller.signal.aborted) {
          setStudy(data);
          setWave(data.waves.find((w) => !w.completed)?.wave ?? 0);
        }
      })
      .catch((err: Error & { status?: number }) => {
        if (!controller.signal.aborted)
          setError(
            err.status === 404
              ? "This study link is unavailable."
              : "Could not load the study. Reopen your link to try again.",
          );
      });
    return () => controller.abort();
  }, [link]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!study || pending || !wave) return;
    const form = new FormData(event.currentTarget);
    const answers = Object.fromEntries(
      study.items.map((item) => {
        const value = form.get(item.code);
        return [
          item.code,
          typeof value === "string" && value.trim() !== ""
            ? Number(value)
            : null,
        ];
      }),
    );
    setPending(true);
    setError("");
    setNotice("");
    try {
      await api("/study-participation/records", {
        method: "POST",
        body: { link, wave, answers },
      });
      const waves = study.waves.map((w) =>
        w.wave === wave ? { ...w, completed: true } : w,
      );
      setStudy({ ...study, waves });
      setWave(waves.find((w) => !w.completed)?.wave ?? 0);
      setNotice("Observation recorded.");
    } catch (err) {
      if ((err as { status?: number }).status === 404) {
        setStudy(undefined);
        setError("This study link is unavailable.");
      } else
        setError(
          err instanceof Error
            ? err.message
            : "Could not record this observation.",
        );
    } finally {
      setPending(false);
    }
  }
  return (
    <main className="shell">
      <header className="brand">HELPInsights</header>
      <section className="panel">
        <h1>{study?.title ?? "Study participation"}</h1>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        {study && (
          <>
            <p>
              Your observations are linked across waves using a study pseudonym.
              For consent or withdrawal, contact your research team through the
              study’s external process.
            </p>
            {wave ? (
              <form key={wave} onSubmit={submit}>
                <fieldset disabled={pending}>
                  <legend>Record an observation</legend>
                  <label>
                    Study wave
                    <select
                      value={wave}
                      onChange={(e) => {
                        setWave(Number(e.target.value));
                        setNotice("");
                        setError("");
                      }}
                    >
                      {study.waves
                        .filter((w) => !w.completed)
                        .map((w) => (
                          <option key={w.wave} value={w.wave}>
                            {w.label}
                          </option>
                        ))}
                    </select>
                  </label>
                  {study.items.map((item) => (
                    <label key={item.code}>
                      {item.label}
                      <input
                        type="number"
                        name={item.code}
                        {...waveNumberInput(item, wave, study.waveItemTypes)}
                      />
                      {item.valueLabels && (
                        <small>
                          {Object.entries(item.valueLabels)
                            .map(([value, text]) => value + " = " + text)
                            .join(" · ")}
                        </small>
                      )}
                    </label>
                  ))}
                  <button>Submit observation</button>
                </fieldset>
              </form>
            ) : (
              <p>All study waves have been recorded.</p>
            )}
          </>
        )}
      </section>
    </main>
  );
}
