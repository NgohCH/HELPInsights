import { useState } from "react";
import { api } from "./api.ts";

const invitationPath = /^\/invite#([A-Za-z0-9_-]{43})$/;

export function takeInvitationFromLocation() {
  const match = invitationPath.exec(location.pathname + location.hash);
  if (location.hash || location.search)
    window.history.replaceState(window.history.state, "", "/invite");
  return match?.[1] ?? "";
}

type Invitation = { path: string; expiresAt: string };

export function SavedInvitation({
  endpoint,
  versionId,
  token,
  saving,
  setSaving,
  onError,
}: {
  endpoint: string;
  versionId: string;
  token: string;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onError: (message: string) => void;
}) {
  const [invitation, setInvitation] = useState<Invitation>();

  async function create() {
    if (saving) return;
    setSaving(true);
    onError("");
    try {
      const { data } = await api<Invitation>(endpoint + "/invitations", {
        token,
        method: "POST",
        body: { surveyVersionId: versionId },
      });
      if (!invitationPath.test(data.path))
        throw new Error("Invitation link unavailable");
      setInvitation(data);
    } catch (failure) {
      onError(
        failure instanceof Error
          ? failure.message
          : "Could not create the invitation link",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="actions">
      <button
        type="button"
        className="secondary"
        disabled={saving}
        onClick={() => void create()}
      >
        Create invitation link
      </button>
      {invitation && (
        <>
          <a href={invitation.path} target="_blank" rel="noreferrer">
            Open invitation link
          </a>
          <p role="status">
            This one-use link expires at{" "}
            {new Date(invitation.expiresAt).toLocaleString()}.
          </p>
        </>
      )}
    </div>
  );
}
