import { createRoot } from "react-dom/client";
import { Creator } from "./creator.tsx";
import { CaseHandoff } from "./case-handoff.tsx";
import { Operations } from "./operations.tsx";
import { ToolSettings } from "./tool-settings.tsx";
import { LiveQuiz } from "./live-quiz.tsx";
import { Respondent } from "./respondent.tsx";
import { FormalLearner, formalRoomPath } from "./live-formal-assessment.tsx";
import { takeInvitationFromLocation } from "./survey-invitation.tsx";
import { StudyParticipation, takeStudyLink } from "./study-participation.tsx";

const target = document.getElementById("app");
if (!target) throw new Error("Application root missing");

const token = /^\/respond\/([A-Za-z0-9_-]{43})$/.exec(location.pathname)?.[1];
const root = createRoot(target);
const signInOptions = {
  universitySignIn: target.dataset.universitySignIn === "true",
  developmentSignIn: target.dataset.developmentSignIn !== "false",
};
const syntheticCaseHandoff = target.dataset.syntheticCaseHandoff === "true";
const syntheticInvitationLinks =
  target.dataset.syntheticInvitationLinks === "true";
const publicCreatorSignIn = target.dataset.publicCreatorSignIn === "true";
const assessmentRoom = formalRoomPath.exec(location.pathname)?.[1];
const researchStudies = target.dataset.researchStudies === "true";
if (token) root.render(<Respondent token={token} />);
else if (researchStudies && location.pathname === "/study/participate")
  root.render(<StudyParticipation link={takeStudyLink()} />);
else if (syntheticInvitationLinks && location.pathname === "/invite")
  root.render(<Respondent invitation={takeInvitationFromLocation()} />);
else if (location.pathname === "/live/assessment/join" || assessmentRoom)
  root.render(<FormalLearner roomId={assessmentRoom} />);
else if (syntheticCaseHandoff && location.pathname === "/case-handoff")
  root.render(
    <CaseHandoff
      deliveryEnabled={target.dataset.syntheticTicketingDelivery === "true"}
    />,
  );
else if (location.pathname === "/admin/settings")
  root.render(
    <ToolSettings
      researchStudies={researchStudies}
      universitySignIn={signInOptions.universitySignIn}
      publicCreatorSignIn={publicCreatorSignIn}
    />,
  );
else if (location.pathname === "/admin")
  root.render(
    <Operations
      {...signInOptions}
      recoveryNotices={target.dataset.recoveryNotices === "true"}
    />,
  );
else if (
  location.pathname === "/live/host" ||
  location.pathname === "/live/game-host" ||
  location.pathname === "/live/join"
)
  root.render(
    <LiveQuiz
      isHost={location.pathname !== "/live/join"}
      mode={location.pathname === "/live/game-host" ? "game_show" : "live_poll"}
    />,
  );
else
  root.render(
    <Creator
      researchStudies={researchStudies}
      {...signInOptions}
      publicCreatorSignIn={publicCreatorSignIn}
      syntheticCaseHandoff={syntheticCaseHandoff}
      syntheticInvitationLinks={syntheticInvitationLinks}
      liveQuizEnabled={target.dataset.liveQuiz === "true"}
      gameShowEnabled={target.dataset.gameShow === "true"}
    />,
  );
