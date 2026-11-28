import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "./api.ts";

type RecoveryNotice = {
  id: string;
  title: string;
  createdAt: string;
  state: "open" | "acknowledged";
};

export function RecoveryNotices({ token }: { token: string }) {
  const [notices, setNotices] = useState<RecoveryNotice[] | null>(null);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState("");
  const [focusedAcknowledgement, setFocusedAcknowledgement] =
    useState<string>();
  const acknowledgedStatus = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void api<RecoveryNotice[]>("/me/notices", { token, signal }).then(
      ({ data }) => {
        if (!signal.aborted) setNotices(data);
      },
      (failure: unknown) => {
        const status = (failure as { status?: number })?.status;
        if (
          !signal.aborted &&
          status !== 401 &&
          status !== 403 &&
          status !== 404
        )
          setError("Recovery notices are temporarily unavailable");
      },
    );
    return () => controller.abort();
  }, [token]);

  useLayoutEffect(() => {
    if (focusedAcknowledgement) acknowledgedStatus.current?.focus();
  }, [focusedAcknowledgement]);

  async function acknowledge(id: string, trigger: HTMLButtonElement) {
    if (pending !== undefined) return;
    setPending(id);
    setError("");
    try {
      const { data } = await api<RecoveryNotice>(
        "/me/notices/" + id + "/acknowledge",
        {
          method: "POST",
          token,
        },
      );
      if (trigger === document.activeElement) setFocusedAcknowledgement(id);
      setNotices(
        (current) =>
          current?.map((notice) => (notice.id === id ? data : notice)) ?? null,
      );
    } catch (failure) {
      const status = (failure as { status?: number })?.status;
      if (status === 401 || status === 403) setNotices(null);
      else setError("Unable to acknowledge the recovery notice");
    } finally {
      setPending(undefined);
    }
  }

  if (notices === null && !error) return null;

  return (
    <section className="panel" aria-labelledby="recovery-notices-heading">
      <h2 id="recovery-notices-heading">Recovery notices</h2>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notices?.length === 0 && <p>No recovery notices.</p>}
      {!!notices?.length && (
        <ul>
          {notices.map((notice) => (
            <li key={notice.id}>
              <p>
                {notice.title}{" "}
                <time dateTime={notice.createdAt}>
                  {new Date(notice.createdAt).toLocaleString()}
                </time>
              </p>
              {notice.state === "acknowledged" ? (
                <p
                  role="status"
                  tabIndex={-1}
                  ref={
                    notice.id === focusedAcknowledgement
                      ? acknowledgedStatus
                      : undefined
                  }
                >
                  Acknowledged
                </p>
              ) : (
                <button
                  type="button"
                  aria-disabled={pending !== undefined}
                  onClick={(event) =>
                    void acknowledge(notice.id, event.currentTarget)
                  }
                >
                  Acknowledge
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
