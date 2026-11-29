import { useEffect, useId, useState } from "react";
import { api } from "./api.ts";

export function useResponseLimit(
  draft: string,
  workspace: string,
  token: string,
  compatible: boolean,
) {
  const scope = draft && JSON.stringify([draft, workspace, token]);
  const [choice, setChoice] = useState({ scope, text: "" });
  const [revision, setRevision] = useState(0);
  const [access, setAccess] = useState<{
    scope: string;
    revision: number;
    allowed: boolean;
  }>();
  useEffect(() => {
    setChoice({ scope, text: "" });
    setAccess(undefined);
  }, [scope]);
  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    api<{ allowed: boolean }>(
      "/workspaces/" + workspace + "/tools/response-limit",
      { token, signal: controller.signal },
    ).then(
      ({ data }) => {
        if (!controller.signal.aborted)
          setAccess({ scope, revision, allowed: data.allowed });
      },
      () => {
        if (!controller.signal.aborted)
          setAccess({ scope, revision, allowed: false });
      },
    );
    return () => controller.abort();
  }, [scope, workspace, token, revision]);

  const text = choice.scope === scope ? choice.text : "";
  const value = text === "" ? undefined : Number(text);
  const valid =
    value === undefined ||
    (/^\d+$/.test(text) && value >= 1 && value <= 10_000);
  const available = Boolean(
    scope &&
    compatible &&
    access?.scope === scope &&
    access.revision === revision &&
    access.allowed,
  );
  return {
    text,
    value,
    valid,
    available,
    blocked: value !== undefined && (!available || !valid),
    setText: (text: string) => setChoice({ scope, text }),
    refresh: () => setRevision((current) => current + 1),
  };
}

export function ResponseLimitField({
  limit,
  disabled,
}: {
  limit: ReturnType<typeof useResponseLimit>;
  disabled: boolean;
}) {
  const description = useId();
  if (!limit.available && !limit.text) return null;
  return (
    <>
      <label>
        Response limit
        <input
          type="text"
          inputMode="numeric"
          aria-describedby={description}
          aria-invalid={!limit.valid}
          value={limit.text}
          disabled={disabled || !limit.available}
          onChange={(event) => limit.setText(event.currentTarget.value)}
        />
      </label>
      {limit.available ? (
        <p id={description}>
          Leave blank for unlimited responses, or enter a whole number from 1 to
          10,000.
        </p>
      ) : (
        <>
          <p id={description} role="status">
            This publication cannot use the entered response limit. Remove it to
            publish without a limit.
          </p>
          <button
            type="button"
            className="secondary"
            disabled={disabled}
            onClick={() => limit.setText("")}
          >
            Remove response limit
          </button>
        </>
      )}
    </>
  );
}
