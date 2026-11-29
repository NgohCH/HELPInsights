import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";

export type RetentionDates = {
  expiryAt: string;
  protectedUntil: string | null;
};
type Notice = RetentionDates & { id: string; title: string };
type NoticePage = { items: Notice[]; nextCursor: string | null };

export function NoticeDates({ notice }: { notice: RetentionDates }) {
  return (
    <>
      <p>
        Retention period ends{" "}
        <time dateTime={notice.expiryAt}>
          {new Date(notice.expiryAt).toLocaleString()}
        </time>
        .
      </p>
      {notice.protectedUntil && (
        <p>
          A hold protects this survey until{" "}
          <time dateTime={notice.protectedUntil}>
            {new Date(notice.protectedUntil).toLocaleString()}
          </time>
          .
        </p>
      )}
    </>
  );
}

export function RetentionInbox({
  workspaceId,
  token,
  disabled,
  onReview,
}: {
  workspaceId: string;
  token: string;
  disabled: boolean;
  onReview: (id: string, button: HTMLButtonElement) => void;
}) {
  const [page, setPage] = useState<NoticePage | null>(null);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => () => request.current?.abort(), [workspaceId, token]);
  useEffect(() => {
    if (page) heading.current?.focus();
  }, [page]);

  async function load(history: (string | null)[]) {
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    setLoading(true);
    setError("");
    setPage(null);
    try {
      const cursor = history.at(-1);
      const { data } = await api<NoticePage>(
        "/workspaces/" +
          workspaceId +
          "/retention-notices" +
          (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""),
        { token, signal: current.signal },
      );
      if (current.signal.aborted) return;
      setCursors(history);
      setPage(data);
    } catch (failure) {
      if (!current.signal.aborted)
        setError(
          failure instanceof Error
            ? failure.message
            : "Could not load retention notices",
        );
    } finally {
      if (!current.signal.aborted) setLoading(false);
    }
  }
  return (
    <section className="retention-inbox" aria-label="Due retention notices">
      <h3 ref={heading} tabIndex={-1}>
        Due retention notices
      </h3>
      <button
        className="secondary"
        type="button"
        disabled={disabled || loading}
        onClick={() => void load([null])}
      >
        {page ? "Refresh notices" : "View due notices"}
      </button>
      {loading && <p role="status">Loading retention notices…</p>}
      {error && <p role="alert">{error}</p>}
      {page &&
        (page.items.length ? (
          <>
            <p>Page {cursors.length}. Earliest retention deadlines first.</p>
            <ol start={(cursors.length - 1) * 10 + 1}>
              {page.items.map((notice) => (
                <li key={notice.id}>
                  <button
                    type="button"
                    className="secondary"
                    disabled={disabled}
                    onClick={(event) =>
                      onReview(notice.id, event.currentTarget)
                    }
                  >
                    Review {notice.title}
                  </button>
                  <NoticeDates notice={notice} />
                </li>
              ))}
            </ol>
          </>
        ) : (
          <p role="status">
            {cursors.length === 1
              ? "No retention notices are due in this workspace."
              : "No further retention notices are due on this page."}
          </p>
        ))}
      {page && cursors.length > 1 && (
        <button
          type="button"
          className="secondary"
          disabled={disabled || loading}
          onClick={() => void load(cursors.slice(0, -1))}
        >
          Previous notices
        </button>
      )}
      {page?.nextCursor && (
        <button
          type="button"
          className="secondary"
          disabled={disabled || loading}
          onClick={() => void load([...cursors, page.nextCursor])}
        >
          Next notices
        </button>
      )}
    </section>
  );
}
