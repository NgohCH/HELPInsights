import { useCallback, useState, type FormEvent } from "react";
import { StudyWaves, type InstrumentItem } from "./research-studies-waves.tsx";

type Measurement = "nominal" | "ordinal" | "scale";

export type StudySetup = {
  title: string;
  clearanceReference: string;
  consentVersionReference?: string;
  instrumentRightsReference?: string;
  retentionPolicyId: string;
  retentionDays: number;
  assignmentSeed: string;
  arms: string[];
  items: {
    code: string;
    label: string;
    min: number;
    max: number;
    valueLabels?: Record<string, string>;
    measure?: Measurement;
  }[];
  scales: {
    code: string;
    label: string;
    method: "sum" | "mean";
    minAnswered: number;
    items: { code: string; reverse: boolean }[];
  }[];
  waves: { wave: number; label: string; surveyVersionId: string }[];
};
type DraftItem = {
  key: string;
  code: string;
  label: string;
  measure: Measurement;
};
const newItem = (): DraftItem => ({
  key: crypto.randomUUID(),
  code: "",
  label: "",
  measure: "scale",
});
function field(data: FormData, key: string) {
  return String(data.get(key) ?? "").trim();
}
function valueLabels(text: string) {
  if (!text) return undefined;
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf("=");
    const number = line.slice(0, at).trim(),
      label = line.slice(at + 1).trim();
    if (
      at < 1 ||
      !number ||
      !Number.isFinite(Number(number)) ||
      !label ||
      Object.hasOwn(values, number)
    )
      throw new Error(
        "Give each value label its own numeric value and line, for example 1=Low.",
      );
    values[number] = label;
  }
  return values;
}
export function StudySetupForm({
  workspaceId,
  retentionPolicyId,
  onSave,
  onCancel,
}: {
  workspaceId: string;
  retentionPolicyId: string;
  onSave: (setup: StudySetup) => Promise<void>;
  onCancel: () => void;
}) {
  const [items, setItems] = useState<DraftItem[]>(() => [newItem()]);
  const [scales, setScales] = useState<string[]>([]);
  const [waves, setWaves] = useState<string[]>(() => [crypto.randomUUID()]);
  const [pins, setPins] = useState<Record<string, InstrumentItem[]>>({});
  const reportItems = useCallback((wave: string, choices: InstrumentItem[]) => {
    setPins((current) => ({ ...current, [wave]: choices }));
  }, []);
  const choices = (pins[waves[0]] ?? []).filter((item) =>
    waves.every((wave) =>
      pins[wave]?.some((candidate) => candidate.code === item.code),
    ),
  );
  const itemsAvailable = items.every((item) =>
    choices.some((choice) => choice.code === item.code),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function updateItem(key: string, patch: Partial<DraftItem>) {
    setItems((current) =>
      current.map((item) => (item.key === key ? { ...item, ...patch } : item)),
    );
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const consentVersionReference = field(data, "consentVersionReference");
      const instrumentRightsReference = field(
        data,
        "instrumentRightsReference",
      );
      await onSave({
        title: field(data, "title"),
        clearanceReference: field(data, "reference"),
        ...(consentVersionReference && { consentVersionReference }),
        ...(instrumentRightsReference && { instrumentRightsReference }),
        retentionPolicyId,
        retentionDays: Number(field(data, "retentionDays")),
        assignmentSeed: field(data, "seed"),
        arms: field(data, "arms")
          .split(",")
          .map((arm) => arm.trim()),
        items: items.map(({ key, code, label, measure }) => ({
          measure,
          code: code.trim(),
          label: label.trim(),
          min: Number(field(data, key + "-min")),
          max: Number(field(data, key + "-max")),
          valueLabels: valueLabels(field(data, key + "-labels")),
        })),
        scales: scales.map((key) => ({
          code: field(data, key + "-code"),
          label: field(data, key + "-label"),
          method: field(data, key + "-method") === "sum" ? "sum" : "mean",
          minAnswered: Number(field(data, key + "-answered")),
          items: items
            .filter((item) => data.has(key + "-" + item.key + "-include"))
            .map((item) => ({
              code: item.code.trim(),
              reverse: data.has(key + "-" + item.key + "-reverse"),
            })),
        })),
        waves: waves.map((key, i) => ({
          wave: i + 1,
          label: field(data, key + "-label"),
          surveyVersionId: field(data, key + "-version"),
        })),
      });
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Study creation failed.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} aria-label="New research study">
      <h3>New research study</h3>
      <p>
        Use a project already cleared by the Research Ethics Board. Manage
        consent and participant eligibility through your approved external
        process. Setup is fixed when you create the study.
      </p>
      <fieldset disabled={busy}>
        <legend>Study details</legend>
        <label>
          Study title
          <input name="title" required />
        </label>
        <label>
          External clearance reference
          <input name="reference" maxLength={120} required />
        </label>
        <p>
          Enter project document references only. Participant identities and
          signed consent records belong in the approved external system.
        </p>
        <label>
          External consent version reference
          <input name="consentVersionReference" maxLength={120} />
        </label>
        <label>
          Instrument rights reference
          <input name="instrumentRightsReference" maxLength={120} />
        </label>
        <label>
          Study retention days
          <input
            name="retentionDays"
            type="number"
            min="1"
            step="1"
            required
            aria-describedby="study-retention-help"
          />
        </label>
        <p id="study-retention-help">
          Enter the retention period approved for this study, within the
          workspace policy limit.
        </p>
        <label>
          Assignment seed
          <input name="seed" required autoComplete="off" />
        </label>
        <label>
          Assignment arms
          <input name="arms" required placeholder="comparison, workshop" />
        </label>
        <p>
          Separate arm names with commas. The seed keeps each participant’s
          assignment consistent across waves.
        </p>
      </fieldset>
      <fieldset disabled={busy}>
        <legend>Published instruments</legend>
        <StudyWaves
          workspaceId={workspaceId}
          waves={waves}
          setWaves={setWaves}
          reportItems={reportItems}
        />
      </fieldset>
      <fieldset disabled={busy}>
        <legend>Measurement items</legend>
        <p>
          Choose a question present in every selected version. Only
          unconditional numeric questions in public open-link publications are
          eligible. Rating items use whole numbers from 1 to 5, and NPS items
          use whole numbers from 0 to 10.
        </p>
        {items.map(({ key, code, label, measure }, i) => (
          <fieldset key={key}>
            <legend>Item {i + 1}</legend>
            <label>
              Instrument question
              <select
                required
                value={choices.some((q) => q.code === code) ? code : ""}
                onChange={(e) => {
                  const choice = choices.find((q) => q.code === e.target.value);
                  updateItem(key, {
                    code: choice?.code ?? "",
                    label: choice?.label ?? "",
                    measure:
                      choice &&
                      waves.every((w) =>
                        pins[w]?.some(
                          (q) => q.code === choice.code && q.type !== "number",
                        ),
                      )
                        ? "ordinal"
                        : "scale",
                  });
                }}
              >
                <option value="">Choose a shared question</option>
                {choices.map((q) => (
                  <option
                    value={q.code}
                    key={q.code}
                    disabled={items.some(
                      (item) => item.key !== key && item.code === q.code,
                    )}
                  >
                    {q.label} ({q.code})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Item label
              <input
                required
                value={label}
                onChange={(e) => updateItem(key, { label: e.target.value })}
              />
            </label>
            <label>
              Measurement level
              <select
                value={measure}
                onChange={(e) =>
                  updateItem(key, {
                    measure: e.currentTarget.value as Measurement,
                  })
                }
              >
                <option value="nominal">Nominal</option>
                <option value="ordinal">Ordinal</option>
                <option value="scale">Scale</option>
              </select>
            </label>
            <label>
              Minimum value
              <input
                name={key + "-min"}
                type="number"
                defaultValue="1"
                step="any"
                required
              />
            </label>
            <label>
              Maximum value
              <input
                name={key + "-max"}
                type="number"
                defaultValue="5"
                step="any"
                required
              />
            </label>
            <label>
              Value labels (optional)
              <textarea
                className="long-answer"
                name={key + "-labels"}
                placeholder={"1=Low\n5=High"}
              />
            </label>
            {items.length > 1 && (
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  setItems((current) =>
                    current.filter((item) => item.key !== key),
                  )
                }
              >
                Remove item {i + 1}
              </button>
            )}
          </fieldset>
        ))}
        <button
          type="button"
          className="secondary"
          onClick={() => setItems((current) => [...current, newItem()])}
        >
          Add item
        </button>
      </fieldset>
      <fieldset disabled={busy}>
        <legend>Scoring scales</legend>
        {scales.map((key, i) => (
          <fieldset key={key}>
            <legend>Scale {i + 1}</legend>
            <label>
              Scale code
              <input name={key + "-code"} required />
            </label>
            <label>
              Scale label
              <input name={key + "-label"} required />
            </label>
            <label>
              Score calculation
              <select name={key + "-method"}>
                <option value="mean">Mean</option>
                <option value="sum">Sum</option>
              </select>
            </label>
            <label>
              Minimum answered items
              <input
                type="number"
                name={key + "-answered"}
                required
                min="1"
                max={items.length}
                defaultValue="1"
              />
            </label>
            {items.map((item, i) => (
              <ScaleItem
                key={item.key}
                name={key + "-" + item.key}
                label={item.label || "item " + (i + 1)}
              />
            ))}
            <button
              className="secondary"
              type="button"
              onClick={() =>
                setScales((current) => current.filter((value) => value !== key))
              }
            >
              Remove scale {i + 1}
            </button>
          </fieldset>
        ))}
        {items.length < 2 && (
          <p>Add at least two measurement items to define a scale.</p>
        )}
        <button
          className="secondary"
          type="button"
          disabled={items.length < 2}
          onClick={() =>
            setScales((current) => [...current, crypto.randomUUID()])
          }
        >
          Add scale
        </button>
      </fieldset>
      {!retentionPolicyId && (
        <p role="alert">
          Set a workspace retention policy before creating a study.
        </p>
      )}
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button disabled={busy || !retentionPolicyId || !itemsAvailable}>
          Create study
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel setup
        </button>
      </div>
    </form>
  );
}
function ScaleItem({ name, label }: { name: string; label: string }) {
  const [included, setIncluded] = useState(true);
  return (
    <div>
      <label className="classroom-scoring">
        <input
          type="checkbox"
          name={name + "-include"}
          checked={included}
          onChange={(e) => setIncluded(e.target.checked)}
        />
        Include {label}
      </label>
      <label className="classroom-scoring">
        <input type="checkbox" name={name + "-reverse"} disabled={!included} />
        Reverse score {label}
      </label>
    </div>
  );
}
