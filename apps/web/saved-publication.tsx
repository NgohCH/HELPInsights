import { useEffect, useId, useRef, useState } from "react";
import { api } from "./api.ts";
import { PublishAudience, usePublishAudience } from "./publish-audience.tsx";

export type NewPublication = {
  id: string;
  version: number;
  publishedAt: string;
  publicToken?: string;
  eligibilityMode?: "invitation";
};

export function SavedPublication({
  endpoint,
  workspaceId,
  token,
  publicCreator,
  syntheticInvitations,
  etag,
  hasQuestions,
  acceptingResponses,
  saving,
  setSaving,
  onPublished,
  onEnded,
  onError,
}: {
  endpoint: string;
  workspaceId: string;
  token: string;
  publicCreator: boolean;
  syntheticInvitations: boolean;
  etag: string;
  hasQuestions: boolean;
  acceptingResponses: boolean;
  saving: boolean;
  setSaving: (value: boolean) => void;
  onPublished: (version: NewPublication) => void;
  onEnded: () => void;
  onError: (message: string) => void;
}) {
  const [form, setForm] = useState<"publish" | "end" | null>(null);
  const [responseLimit, setResponseLimit] = useState("");
  const [limitAllowed, setLimitAllowed] = useState(false);
  useEffect(() => {
    if (form !== "publish") return;
    const controller = new AbortController();
    api<{ allowed: boolean }>(
      "/workspaces/" + workspaceId + "/tools/response-limit",
      {
        token,
        signal: controller.signal,
      },
    ).then(
      ({ data }) => {
        if (!controller.signal.aborted) setLimitAllowed(data.allowed);
      },
      () => {
        if (!controller.signal.aborted) setLimitAllowed(false);
      },
    );
    return () => controller.abort();
  }, [form, token, workspaceId]);
  const audience = usePublishAudience(
    form === "publish" ? workspaceId : "",
    token,
    "",
    !publicCreator,
    syntheticInvitations && !publicCreator,
  );
  const opener = useRef<HTMLButtonElement>(null);
  const formHeading = useRef<HTMLHeadingElement>(null);
  const formId = useId();

  useEffect(() => {
    if (form) formHeading.current?.focus();
  }, [form]);
  const limit = responseLimit === "" ? undefined : Number(responseLimit);
  const validLimit =
    limit === undefined ||
    (/^\d+$/.test(responseLimit) && limit >= 1 && limit <= 10_000);
  const canPublish =
    hasQuestions &&
    !!audience.mode &&
    (audience.mode !== "university" || !!audience.policyId) &&
    (audience.mode !== "open" ||
      (validLimit && (limit === undefined || limitAllowed)));

  function cancel() {
    setForm(null);
    onError("");
    opener.current?.focus();
  }

  async function publish() {
    if (!canPublish || saving) return;
    setSaving(true);
    onError("");
    try {
      const mode = audience.mode;
      const { data } = await api<NewPublication>(endpoint + "/publish", {
        token,
        method: "POST",
        headers: { "If-Match": etag },
        body:
          mode === "university"
            ? {
                eligibilityMode: "university",
                universityPolicyId: audience.policyId,
              }
            : {
                eligibilityMode: mode,
                ...(mode === "open" &&
                  limit !== undefined && { responseLimit: limit }),
              },
      });
      setForm(null);
      onPublished(data);
    } catch (failure) {
      if (audience.mode === "university") audience.refresh();
      onError(
        failure instanceof Error
          ? failure.message
          : "Could not publish the saved draft",
      );
    } finally {
      setSaving(false);
    }
  }

  async function endCollection() {
    if (!acceptingResponses || saving) return;
    setSaving(true);
    onError("");
    try {
      await api(endpoint + "/close", { token, method: "POST" });
      onEnded();
    } catch (failure) {
      onError(
        failure instanceof Error
          ? failure.message
          : "Could not end response collection",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="actions">
        <button
          type="button"
          className="secondary"
          disabled={saving || !hasQuestions}
          aria-expanded={form === "publish"}
          aria-controls={form === "publish" ? formId : undefined}
          onClick={(event) => {
            opener.current = event.currentTarget;
            audience.setMode("");
            audience.setSelectedId("");
            setResponseLimit("");
            setLimitAllowed(false);
            onError("");
            setForm("publish");
          }}
        >
          Publish saved draft
        </button>
        {acceptingResponses && (
          <button
            type="button"
            className="secondary"
            disabled={saving}
            aria-expanded={form === "end"}
            aria-controls={form === "end" ? formId : undefined}
            onClick={(event) => {
              opener.current = event.currentTarget;
              onError("");
              setForm("end");
            }}
          >
            End response collection
          </button>
        )}
      </div>
      {form === "publish" && (
        <div id={formId}>
          <h4 ref={formHeading} tabIndex={-1}>
            Choose respondent access
          </h4>
          {acceptingResponses && (
            <p>
              Publishing creates a new link. Earlier links keep their existing
              respondent access.
            </p>
          )}
          <PublishAudience
            audience={audience}
            disabled={saving}
            requiresSelection
          />
          {audience.mode === "open" && limitAllowed && (
            <>
              <label>
                Response limit
                <input
                  type="text"
                  inputMode="numeric"
                  aria-describedby={formId + "-response-limit"}
                  aria-invalid={!validLimit}
                  disabled={saving}
                  value={responseLimit}
                  onChange={(event) =>
                    setResponseLimit(event.currentTarget.value)
                  }
                />
              </label>
              <p id={formId + "-response-limit"}>
                Leave blank for unlimited responses, or enter a whole number
                from 1 to 10,000.
              </p>
            </>
          )}
          {audience.mode === "open" && !limitAllowed && limit !== undefined && (
            <p role="alert">
              Response limit access changed. Cancel and reopen the publication
              to review your options.
            </p>
          )}
          <div className="actions">
            <button
              type="button"
              disabled={saving || !canPublish}
              onClick={publish}
            >
              Publish version
            </button>
            <button
              type="button"
              className="secondary"
              disabled={saving}
              onClick={cancel}
            >
              Cancel publication
            </button>
          </div>
        </div>
      )}
      {form === "end" && (
        <div id={formId}>
          <h4 ref={formHeading} tabIndex={-1}>
            End response collection
          </h4>
          <p>
            This closes every respondent link to this survey. Existing survey
            responses and publication versions are retained.
          </p>
          <div className="actions">
            <button type="button" disabled={saving} onClick={endCollection}>
              Confirm end of collection
            </button>
            <button
              type="button"
              className="secondary"
              disabled={saving}
              onClick={cancel}
            >
              Keep collecting
            </button>
          </div>
        </div>
      )}
    </>
  );
}
