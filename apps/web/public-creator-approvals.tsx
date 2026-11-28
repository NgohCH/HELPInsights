import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { api } from "./api.ts";

const endpoint = "/admin/public-creator-approvals";
type Approval = {
  id: string;
  subject: string;
  userId: string;
  workspaceId: string;
  approvedAt: string;
  revokedAt: string | null;
};
type ApprovalList = { issuer: string; approvals: Approval[] };
type ApprovalChange =
  | { action: "approve"; subject: string; userId: string; workspaceId: string }
  | { action: "revoke"; approvalId: string };

export function PublicCreatorApprovals() {
  const [list, setList] = useState<ApprovalList | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [focusedRevocation, setFocusedRevocation] = useState<string | null>(
    null,
  );
  const revokedStatus = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    api<ApprovalList>(endpoint, { token: "", signal: controller.signal }).then(
      ({ data }) => {
        if (!controller.signal.aborted) setList(data);
      },
      (failure: Error) => {
        if (!controller.signal.aborted) setError(failure.message);
      },
    );
    return () => controller.abort();
  }, []);

  useLayoutEffect(() => {
    if (focusedRevocation) revokedStatus.current?.focus();
  }, [focusedRevocation]);

  async function change(
    body: ApprovalChange,
    message: string,
    trigger?: HTMLButtonElement,
  ) {
    if (pending) return false;
    setPending(true);
    setError("");
    setStatus("");
    try {
      const {
        data: { approval },
      } = await api<{ approval: Approval }>(endpoint, {
        token: "",
        method: "POST",
        body,
      });
      if (body.action === "revoke" && trigger === document.activeElement)
        setFocusedRevocation(approval.id);
      setList((current) => {
        if (!current) return current;
        const approvals =
          body.action === "approve"
            ? [approval, ...current.approvals]
            : current.approvals.map((item) =>
                item.id === approval.id ? approval : item,
              );
        return { ...current, approvals };
      });
      setStatus(message);
      return true;
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Could not save approval",
      );
      return false;
    } finally {
      setPending(false);
    }
  }

  async function approve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = new FormData(form);
    const saved = await change(
      {
        action: "approve",
        subject: String(input.get("subject") ?? ""),
        userId: String(input.get("userId") ?? "").trim(),
        workspaceId: String(input.get("workspaceId") ?? "").trim(),
      },
      "Public creator approved",
    );
    if (saved) form.reset();
  }

  return (
    <section className="panel" aria-labelledby="public-creator-approvals-title">
      <h2 id="public-creator-approvals-title">Public creator approvals</h2>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {status && <p role="status">{status}</p>}
      {!list && !error && <p role="status">Loading public creator approvals</p>}
      {list && (
        <>
          <p>
            Configured issuer <code>{list.issuer}</code>
          </p>
          <p>
            Confirm the provider subject before approving an existing workspace
            owner or editor.
          </p>
          <form onSubmit={approve}>
            <fieldset disabled={pending}>
              <label>
                Provider subject
                <input
                  name="subject"
                  required
                  maxLength={255}
                  autoComplete="off"
                />
              </label>
              <label>
                Local user ID
                <input
                  name="userId"
                  required
                  maxLength={36}
                  autoComplete="off"
                />
              </label>
              <label>
                Author's workspace UUID
                <input
                  name="workspaceId"
                  required
                  maxLength={36}
                  autoComplete="off"
                />
              </label>
              <button type="submit">Approve public creator</button>
            </fieldset>
          </form>
          {list.approvals.length === 0 ? (
            <p>No public creator approvals recorded.</p>
          ) : (
            <table aria-label="Public creator approval history">
              <thead>
                <tr>
                  <th scope="col">Provider subject</th>
                  <th scope="col">Local user</th>
                  <th scope="col">Workspace</th>
                  <th scope="col">Status</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {list.approvals.map((approval) => (
                  <tr key={approval.id}>
                    <th scope="row">{approval.subject}</th>
                    <td>{approval.userId}</td>
                    <td>{approval.workspaceId}</td>
                    <td>
                      <span
                        ref={
                          approval.id === focusedRevocation
                            ? revokedStatus
                            : undefined
                        }
                        tabIndex={approval.revokedAt ? -1 : undefined}
                      >
                        {approval.revokedAt ? "Revoked" : "Active"}
                      </span>{" "}
                      <time
                        dateTime={approval.revokedAt ?? approval.approvedAt}
                      >
                        {new Date(
                          approval.revokedAt ?? approval.approvedAt,
                        ).toLocaleString()}
                      </time>
                    </td>
                    <td>
                      {!approval.revokedAt && (
                        <button
                          type="button"
                          aria-disabled={pending}
                          onClick={(event) =>
                            void change(
                              { action: "revoke", approvalId: approval.id },
                              "Public creator approval revoked",
                              event.currentTarget,
                            )
                          }
                        >
                          Revoke approval
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}
