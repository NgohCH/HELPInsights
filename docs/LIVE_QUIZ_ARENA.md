# Live Quiz Arena — product, engineering and acceptance specification

**Status:** Required product capability in the unified autonomous build; **not implemented or verified** by this document. **Activation:** independent release gate after security and runtime evidence. **Design goal:** a Kahoot-style *interaction pattern* with an original interface and no copying of proprietary code, branding, audio or graphic assets.

## Available creator workflow

The disposable app launches Live Poll, Game Show and Classroom Learning from an authorised creator's public publication. Same-origin presenter connections reuse the creator's University browser session. The participant still uses a lobby PIN and room capability. Live tools use unconditional choice questions. Game Show presenters choose a private answer and duration for each published question. Each question closes before the next opens.

Classroom Learning requires a University presenter and at least two published choice questions. The presenter can write a hint and an explanation of up to 500 characters each per question. The complete room creation JSON has a shared limit of 65,536 UTF-8 bytes. During the untimed session, the presenter can show a hint while answers are open and reveal the explanation after closing. Private scoring is off by default. When enabled, each guest sees their own score after reveal.

While the presenter can see a lobby's join PIN, choose **Show lobby QR code** to display or download the join QR. The participant's browser fills the PIN and removes it from the displayed URL. The participant chooses **Join live lobby**. The PIN and QR disappear from the presenter screen at expiry. The ordinary admission checks still apply. The Formal Assessment sign-in and admission flow uses its own entry point.

In **Workspace surveys**, the saved survey details offer live presentation for the latest publication when it is eligible. If another editor publishes a newer version while the details are open, reload the saved survey to present the newer publication. The live poll uses the published question title when ordinary collection appends an earlier answer label. Ending ordinary collection removes the saved launch action and leaves an existing room under the presenter's control.

The University presenter can choose **Resume live presentation** after reloading the creator tab or leaving setup for a different publication in the same mode. The creator tab stores only the UUID of the most recently opened room. Opening a new lobby replaces the reference. The host-only snapshot authorises the current browser session before offering the action, and the WebSocket authenticates again when it connects. Connected participants stay in the room. An ended Game Show remains available until the presenter releases its scores or archives it. Other finished rooms and references rejected by the server are dropped. The PIN is displayed when the lobby is opened, and PostgreSQL keeps its hash. A resumed lobby uses any PIN already shared with guests until it expires.

## Formal Assessment

The opt-in synthetic workflow opens a room from a current University-only publication with at least two unconditional single-choice questions. The room pins its approved workspace eligibility policy and freezes the presenter's correct-option choices. Each signed learner needs an active grant for that policy and a valid lobby PIN. Direct room recovery verifies the same attempt after the PIN expires.

The presenter can resume the same unreleased room after reloading the creator tab. The presenter opens and closes questions, ends the session, and explicitly releases results. Accepted answers store a durable receipt and earn one point for a correct choice. Each learner sees their own total after release. The dedicated authenticated browser journey and seeded upgrade passed in the disposable stack. [Exact runtime evidence](../evidence/WP-055-formal-runtime/6763f2421320752e7e54ab4f474c2d771782588f.md)

One synthetic cohort passed with 50 signed learners, 51 WebSocket connections and 100 durable receipts. Multiple app replicas, timed accommodations, educator exports, retention acceptance and live University acceptance remain separate gates. [Cohort evidence](../evidence/WP-055-formal-concurrency/23bc2dbb45c4986e4d2e6f0870608da4a9604cab.md)

## User journeys

**Lecturer/host:** Smart Wizard → Pop Quiz → author/clone questions → choose Live delivery → Game Show / Classroom Learning / Live Poll / Formal Assessment → set timing, audience, access, score, leaderboard and results release → readiness check → publish immutable quiz → start live session → share PIN/QR or sanctioned in-app link → admit/join participants → start/pause/advance/reveal/end → review results and export. A host may abandon and restart a *session* without altering the published quiz definition.

**Participant:** enter short-lived PIN or scan QR → optional OIDC/Person Registry eligibility handshake if the host requires it → receive audience-scoped participant capability → show lobby and connection status → receive question/choices → answer once before server deadline → get durable receipt → optionally view explanations and ranking → reconnect and resynchronise when disconnected. A QR or PIN is not a substitute for identity verification for assessed sessions.

## Presentation modes

| Mode | Controls | Default confidentiality |
|---|---|---|
| Game Show | timed questions, accuracy or accuracy+speed scoring, configurable leaderboard | nickname aliases; public rankings opt-in |
| Classroom Learning | presenter-paced progression, hints/explanations, optional scoring | individual scores private unless explicitly disclosed |
| Live Poll | live distribution of votes, no competitive leaderboard | aggregate-only with group thresholds and suppression |
| Formal Assessment | authenticated participant, attempt and eligibility rules, delayed results, export | names and scores restricted to authorised educators |

Modes share canonical questions and scoring policies; no duplicate data model or separate authentication implementation. Non-competitive default should remain easy to select in education settings.

## Question and scoring model

Reuse supported canonical question types: single/multi-select, true/false, image choices, order/ranking and no-score polls. Support per-question server deadlines, explicit points, answer reveal/feedback timing, configurable speed bonus and deterministic tie-breaking. Never score solely in JavaScript running on a participant device. Define exactly how late submissions, reconnecting devices, paused clocks, skipped questions and simultaneous ties are handled. Disclose timing tolerances and accommodations. Server clock must be authoritative; all accepted answers are committed to PostgreSQL with idempotent uniqueness constraints before receipt. Store quiz version, session, participant alias scope, question code, answer payload, authoritative accepted timestamp and calculated score/rule version.

## Session and realtime design

- Lifecycle: `draft`, `lobby`, `running`, `paused`, `ended`, `archived`; transitions authorised by presenter and concurrency-checked against revision.
- Use websocket (or equivalent) for low-latency state broadcasts and optional polling fallback. PostgreSQL durable authoritative session/answer/score state; realtime broker transports notifications but must not be the only persistence store.
- Expiring PINs with anti-enumeration controls; QR links to limited join page only. Presenter/admin roles never conveyed through URL query arguments.
- Rejoin using narrowly scoped participant credentials. An authenticated participant has one active logical participant record per session; anonymous mode must explicitly describe its limits on duplicate control.
- Broadcast event sequence numbers; replay/snapshot after reconnect; stale messages must not roll back session state.
- Graceful degraded mode: if realtime is unavailable, show reconnect state, do not fabricate scores and either pause the session or use tested fallback by mode.

## Security and privacy

Protect access by tenant, workspace, quiz version and session membership. Signed-in assessable sessions must verify OIDC and optional Person Registry attributes server-side. Rate-limit joins and answers; CSRF/origin protections for sessions and sockets; bound payload sizes; use secure transport and no raw PII in leaderboards unless disclosure is permitted. Guest nicknames must be sanitised. Never link anonymous session answers to registry identifiers through logs or exports. Respect survey version, retention, consent, audit and export policies; no longer retention merely because scores are entertaining.

## Reporting and data exports

Report participation, completion, correct-answer proportion, response latency and per-question difficulty with privacy controls and minimum group thresholds. Link results to existing analytics and JASP-ready export: stable variable names, coded answers, explicit missing values, session/quiz-version metadata and a separate codebook. In a formal assessment, individual performance must be visible only to an authorised educator and the respondent according to the release policy. Scores must be reproducible from recorded scoring version and accepted answers.

## Operator controls and self-healing reports

Track active room count, join/answer rate, transport disconnects, late answer rejection, outbox backlog and failed broadcasts. Auto-restart unhealthy processes and recover subscription state within bounded policy; log detection, actions, outcome and post-recovery verification in the Administrative Control Centre. Critical incidents/abuse must create actionable notices. Automatic restart cannot alter accepted results.

## Required local integration and load proof

Using **GitHub commit SHA + Docker Engine + real PostgreSQL**, exercise a published multi-question quiz with 50 synthetic simultaneous participants (initial minimum), live host and attendee UIs, secure join, answer deadlines, optional ranking, presenter pause/advance, complete session, authorised analytics, JASP-friendly export and disposal policy. Test at least:

1. Two participants submitting at boundary; one response/score per player/question with SQL uniqueness and idempotency assertions.
2. Changed client clock or tampered score rejected; only authoritative server scoring persists.
3. Presenter disconnected during active question; reconnected host restores correct session state.
4. Realtime process stopped/restarted; participants recover from durable snapshot and no duplicates.
5. Invalid/expired/guessed PIN, forged presenter command, cross-tenant session ID and unauthorised result access rejected.
6. Game Show with rankings on/off, Classroom Learning, Live Poll and Formal Assessment each tested in browser.
7. Mobile, projector, keyboard, screen-reader, reduced-motion and network-loss handling tested.
8. Verified incident and recovery records visible in admin; exports and retention/identity boundaries validated.

Do not state concurrency scalability beyond tested limits; record latency, error counts, hardware/runner specs, trace samples, exact commands and known limitations. Independent reviewer must challenge a plausible failure even when all automated checks pass.

## Work package sequence and release rule

WP-053 contract and session persistence → WP-054 server scoring/concurrency → WP-055 UI/modes → WP-056 operations, integrations and independent verification. Work in separate Git worktrees once shared types are reviewed. Product owner and security/operations approver authorise production activation. Do not automatically run public classroom sessions as a development test.
