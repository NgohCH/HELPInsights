# HELPInsights deployment and upgrade guide

Use this guide to assign ownership, gather prerequisites and rehearse a release before booking production activation. The local doctor, disposable install demo and readiness checklist are available today. Production provisioning, first-administrator setup and production upgrade and recovery commands still require verified implementations.

Follow [GitHub and Docker runtime verification](GITHUB_DOCKER_RUNTIME_VERIFICATION.md) for exact-revision checks with fresh images, disposable PostgreSQL, migrations, API and browser tests, backup restore and vulnerability checks.

## Prepare before the deployment window

Open a release record for each environment. For every row, enter the owner, due date, target value or approved reference, and completion evidence. Record who can approve, operate and recover the release. Store references to secrets in the release record and keep the values in the University's approved secret store.

| Area | Prepare | Evidence to attach |
|---|---|---|
| Release | Source commit, signed artifact or image digest, compatibility notes, previous known-good artifact | Signature verification, required GitHub checks and vulnerability review |
| Host and network | Approved Linux host, Docker Engine and Compose, sizing, persistent volumes, DNS, HTTPS, reverse proxy, firewall and required outbound connectivity | Host and capacity checks, DNS, TLS and network tests |
| Data | Dedicated PostgreSQL, migration and runtime roles, encrypted backups, restore permissions and retention settings | Connectivity and role checks, migration rehearsal and measured isolated restore |
| Storage and operations | Required object storage, monitoring, alerts, service owner and on-call contacts | Storage access verification and alert delivery test |
| Identity | Approved Entra tenant and app registrations, exact HTTPS callback, MFA policy, test accounts, first-admin method and protected configuration references | Allowed and denied creator and operator sign-ins, research-tool denial for public creators, user and group grant and revocation checks, MFA and first-admin evidence |
| Survey audiences | Departments, intended distributions and eligible and ineligible test scenarios | Approved eligibility policy version and acceptance results for each University-only distribution |
| Integrations | Enabled and deferred clients, their purpose, identity, operations, resources and owners | Administrator-only settings access, allowed and denied calls, credential expiry and revocation for each enabled client |
| Release operations | Change window, approver, smoke checks, stop conditions, recovery decision owner and incident contacts | Documented rehearsal, acceptance decision and tested recovery path |

### Department eligibility and integration records

- For each University-only distribution, record the department, policy owner, approved rule identifier and version, institutional authority and minimum eligibility inputs. Record who approves changes and which distributions are affected. One department may approve a teaching cohort while another uses programme membership. Verify an eligible account, an ineligible account and denial when eligibility cannot be confirmed. Keep identity and eligibility evidence separate from anonymous answers. University research clearance and consent follow the existing external process.
- For each enabled integration, record its department, environment, client identity, delegated or approved unattended access, permitted operations, data and workspace scope, and the owner for credential renewal and revocation. Departments can use the same product with different access. Validate each client's own grant. [API guide](API_GUIDE.md#university-sign-in-and-integration-acceptance)

## Standard deployment sequence

1. **Freeze the release.** Verify the approved target, artifact digest, signature, compatibility and CI evidence. Record the prior release and the applicable migration and recovery procedures.
2. **Rehearse in isolation.** Run the local checks below using the candidate and synthetic data. Rehearse the target configuration, first-admin procedure and migration. Restore a backup into isolation, measure recovery and close required failures.
3. **Review readiness.** Run the checklist against the prepared evidence. Review each department policy and enabled client separately. Attach the checklist receipt to the target and digest. The release owner approves the window and the actions allowed. Any pending or failed required check stops activation.
4. **Prepare the target during the approved window.** Reconfirm target and release identity, apply the reviewed configuration, create a recoverable backup and record its restore point. Apply the approved migrations and start pinned services. Verify internal readiness before opening traffic.
5. **Run acceptance.** Use approved test accounts and synthetic answers. Verify first-admin access, allowed and denied creator and operator access, anonymous public submission, each enabled University-only policy, each enabled client, results and export. Check alerting, redaction and service health.
6. **Activate and hand over.** Record the release owner's decision, enable approved traffic or features and monitor agreed thresholds. Hand the service owner the redacted release record with the deployed digest, schema version, smoke results, backup reference and follow-up owners.

If a required acceptance check fails, stop activation and record the failure. If traffic is already open, apply the approved containment plan and escalate to the recovery decision owner. Roll back the application only if the current schema is compatible with the previous release. For committed migrations or external side effects, follow the approved forward fix or restore procedure, then verify access and data integrity before resuming.

### Creator policies and integration recovery

Before a migration rehearsal, seed a synthetic template approval, a published synthetic consent notice and an integration client. Drain and stop earlier application instances before migrating from schema 019. Schema readiness checks require the running image and migration ledger to match. Start the matching candidate after migrations; prove template settings, existing consent and scoped client access and review the recorded audit. The template settings SQL entry points remain compatible through the upgrade. Synthetic consent publication uses the new application's protected database entry point.

Before applying migration 040, drain and stop earlier application instances. Start only the matching application version after migration and wait for readiness to confirm the exact ledger. PostgreSQL rejects a new submission to a full publication even if an older application reaches the database. The matching application translates that refusal to the documented conflict response.

Keep integration endpoints disabled while restoring a database. A snapshot may contain credentials or grants that were replaced or revoked after that backup. Reconcile grants and client state against the approved change record. Revoke and re-register affected clients if their current authorization cannot be established. Verify revoked credentials fail, scoped credentials work, and audit records are available before re-enabling access. Use a matching database backup and image if a schema downgrade is required.

## Local development first run

Run from a versioned HELPInsights checkout with the Node version declared in `package.json`, Corepack, Docker Engine and Compose. Select a local Docker context with a Linux engine. The doctor checks the revision and worktree state, pinned pnpm, lockfile, Docker and Chromium, and reports a nonzero exit code on failure. It does not install dependencies or start containers.

```powershell
corepack.cmd pnpm doctor:local
corepack.cmd pnpm install:demo
```

On macOS or Linux, use `corepack` without the `.cmd` extension. On a fresh checkout the doctor can report that Chromium or the locked dependencies are missing. The install demo checks the host first, installs the pinned packages and Chromium, and then uses the existing disposable Compose verification runner. It seeds a synthetic workspace owner and development session and exercises create, publish, respond, PostgreSQL restart, results, and JASP export in Chromium. It never bootstraps a reusable administrator.

A successful run removes its own named Compose services and volume and prints `LOCAL_INSTALL_RECEIPT` with checkout, toolchain, readiness and verification results. The receipt describes a completed test run, so there is no retained service URL. A failed stage exits nonzero and leaves no success receipt. The runtime log remains under `runtime-evidence/`, and any retained browser traces belong under `test-results/`.

A receipt marked `modified` shows an advisory revision SHA. Run from a clean checkout for exact-revision evidence. On Linux, a Chromium launch failure from missing system libraries may require a separately approved `corepack pnpm exec playwright install --with-deps chromium` run.

Separate deployment work covers signed release setup, approved database provisioning, TLS, time-limited first administrator setup, MFA or SSO, and reviewed upgrade and rollback procedures.

### Synthetic first-administrator rehearsal

The isolated acceptance fixture pre-binds one synthetic University issuer and subject and seeds a proof that expires within five minutes. When additive migration 037 is installed, `corepack pnpm first-admin:setup --issuer http://oidc-simulator:3002 --subject <fixture-subject>` redeems that proof for the existing account. Use `NODE_ENV=test`, `HELPINSIGHTS_DEV_FIRST_ADMIN_SETUP=synthetic` and the disposable first-admin database. Supply the generated proof through piped stdin. The command prints a status-only receipt and grants system administrator access without workspace or operations membership.

The normal installer and deployment checklist do not launch this rehearsal. Real operator proof issuance, protected production setup and University tenant approval follow the release process. [Synthetic acceptance criteria](../evidence/ENG-018-first-admin/test-criteria.md)

## Supported initial deployment

- Linux x86_64/arm64 host capable of running a supported Docker Engine and Compose plugin; backed by persistent volumes; non-root application containers.
- TLS-terminating reverse proxy/load balancer with valid certificates, HTTPS-only client access, and an upstream DDoS/WAF control where internet-facing.
- Dedicated PostgreSQL database or managed PostgreSQL instance; encrypted backups; least-privilege DB role; object storage for permitted uploads/exports.
- Outbound connectivity for optional SMTP, OIDC discovery and vulnerability advisory feeds. No mandatory internet access for core survey operation once dependencies are provisioned.
- Resources are **provisional** until load testing. Start pilot capacity planning at >=2 vCPU, >=4 GB RAM and >=30 GB persistent space plus database backups; test against actual concurrency/attachments. Do not present these as certified minimums.

## Installation wizard: target user journey

1. Download a signed release archive and verify its digest/signature. Read versioned release notes and compatibility matrix.
2. Unpack on an approved host, configure a DNS name/TLS proxy and Docker environment; never paste real credentials into chat or commits.
3. Run `./scripts/doctor` to check OS/runtime, container capability, ports, disk, TLS, DNS, DB connectivity, storage, backups and clock synchronisation. Report green/warning/fail with remediation.
4. Run `./scripts/install` (terminal wizard initially; graphical wizard optional). Collect hostname, deployment mode, database details via protected secret input, storage and notification settings; generate `.env` with restrictive permissions; no default admin passwords.
5. Preflight database permissions and migration compatibility. Show migration plan; require approval before touching an existing database. Create isolated roles/schema according to least privilege.
6. Launch services with a controlled Compose profile and readiness checks. Disable public access to internal admin/debug/metrics routes.
7. Create first administrator via a one-time, time-limited setup token on a protected endpoint or localhost command. Require bootstrap MFA/SSO configuration where policy mandates it, and revoke setup capability immediately.
8. Run end-to-end acceptance checks with synthetic data: create/publish/submit/export/delete sample survey; verify dashboard, alerts and health; validate restore procedure.
9. Deliver installation receipt: release digest, schema version, health/backup results, URLs, optional integration status, warnings and next maintenance tasks. **No secrets in receipt.**

## Wizard checklist and readiness evidence

For a release review, pass the approved target alias and the immutable application image digest together. The JSON receipt records them in `release.target` and `release.digest`, including on failed or incomplete runs. Use the target alias from the release record and a nonsecret digest verified separately against your artifact registry. A rehearsal run that omits both options produces an unbound receipt.

Example for a fictional target and digest:

```text
corepack pnpm deploy:checklist --target=synthetic-campus --release-digest=sha256:abababababababababababababababababababababababababababababababab
```

The operator completes the checklist for the selected environment and audience. Show each check as pending, passed, failed, or skipped for a documented optional component. Record evidence and remediation for failed steps. Required checks must pass before the wizard marks the checklist ready for review. Keep the receipt with the exact deployment target, release digest and supporting evidence in the release record.

- [ ] Release and host. Verify the release digest, supported runtime, DNS, HTTPS, network access, capacity, database and storage.
- [ ] Inputs and secrets. Collect environment, public URL, database and backup settings, operator ownership and protected secret references. Keep secrets out of the checklist and installation receipt.
- [ ] Entra and access. Confirm the approved tenant and application registration, redirect URLs, MFA enforcement and first administrator. Verify an authorised creator can publish and a signed-in user without workspace authoring authority is denied.
- [ ] Approved public creators. If enabled, verify the approved external issuer, app registration, exact /auth/public/callback URL and protected identity database access. Confirm an existing owner or editor can sign in through an active workspace approval. Revoke a synthetic grant and verify the active session loses access. Keep research and system administration unavailable to that public session.
- [ ] Survey audiences. Submit to a public survey without University sign-in. For each enabled University-only distribution, verify its approved policy version, eligible acceptance and ineligible denial. Use authorised test accounts and synthetic answers.
- [ ] Classroom Learning. If enabled, verify HTTPS and WebSocket upgrades through the proxy and validate stable connections with a synthetic University presenter and two synthetic guests. Confirm reconnect restores the same room, hints and feedback follow the presenter, and each participant sees only their own private score after reveal.
- [ ] Game Show. If enabled, complete the [Game Show preparation and rehearsal](#game-show-preparation-and-rehearsal) and include `--game-show` in the checklist invocation.
- [ ] Formal Assessment. If enabled, confirm the approved University provider and pinned eligibility policy, and verify an ineligible signed-in user is denied room access. Use synthetic participants to verify HTTPS and WebSocket upgrades through the target proxy, presenter-controlled private score release after ending, and recovery of the same attempts and individual scores after an app restart.
- [ ] Integrations. For each enabled application, record its owner, approved permissions and workspace scope. Verify one permitted call, one out-of-scope denial and denial after revocation. Record any optional integration left off.
- [ ] Data and recovery. Review the migration plan, verify database readiness, test backup restoration and smoke-test creation, publication, response and permitted export.
- [ ] Activation. Review the redacted receipt and record the deployment owner’s approval. For research, the University’s external clearance and consent process governs the study.

Run the terminal checklist with `corepack pnpm deploy:checklist`. Compare the release configuration with the optional feature flags before starting. If approved public creator sign-in is enabled, add `--public-creators` and verify the `HELPINSIGHTS_PUBLIC_OIDC_` configuration, HTTPS redirect and local approval ownership. If Classroom Learning is enabled, add `--classroom` and verify `LIVE_QUIZ_ENABLED`, `LIVE_CLASSROOM_ENABLED`, protected `LIVE_QUIZ_PIN_KEY` and the University application's HTTPS origin. An explicit `LIVE_QUIZ_ORIGIN` is optional when the University application origin is configured. If supplied, it must match that origin. A target using both runs `corepack pnpm deploy:checklist --public-creators --classroom`. The receipt lists these component selections and skips only the optional checks left off.

For a Formal Assessment target, add `--formal-assessment`. Select **University** or **both**. An enabled Formal Assessment check blocks a public-only target. Verify University sign-in, `HELPINSIGHTS_UNIVERSITY_ELIGIBILITY`, `LIVE_QUIZ_ENABLED`, `LIVE_FORMAL_ASSESSMENT_ENABLED`, and the protected `LIVE_QUIZ_PIN_KEY`. Use the approved University HTTPS application origin through the target WebSocket proxy. The flag can be combined with the other checklist flags and attests to evidence already reviewed by the operator.

Select public, University, or both, then indicate whether approved external API integrations are enabled. Answer each prompt after checking its evidence. The command prints a redacted `DEPLOYMENT_CHECKLIST` receipt with the operator's attestations. `READY_FOR_REVIEW` means all applicable steps were attested. `BLOCKED` and `INCOMPLETE` return a nonzero exit code. Activation and approval follow the University deployment process.

The local installation demo verifies the disposable development journey independently. Production host provisioning, institutional verification, and approved activation remain open.

### Game Show preparation and rehearsal

1. Prepare a matching application image and PostgreSQL migration ledger including migrations 038 and 039 for timed questions and private score release. Set `LIVE_QUIZ_ENABLED=true` and `LIVE_GAME_SHOW_ENABLED=true` in the candidate environment. Supply a stable, protected `LIVE_QUIZ_PIN_KEY` of at least 32 bytes across instances and restarts. Use the University application HTTPS origin. If you specify `LIVE_QUIZ_ORIGIN`, it must match. Configure the reverse proxy to forward WebSocket upgrades at `/api/v1/live-sessions/{roomId}/socket` on that origin.
2. Use a synthetic signed University workspace owner or editor to publish an open anonymous survey containing two unconditional single-choice questions. Choose **Present a Game Show**, set each correct answer and a duration from 5 to 120 seconds. In a separate rehearsal lobby, open the QR preview and keep the room in its lobby state until the issued 30-minute PIN expires. Confirm the presenter sees an expiry message, the PIN, QR preview and download disappear, and the manual guest join link remains. Verify a new guest cannot enter with the expired PIN.
3. In the active rehearsal lobby, join two synthetic guests through `/live/join` before expiry. Use separate browser sessions and keep the guest pages open. Start a question and give the two guests different answers. Restart the application with its PostgreSQL data preserved. Confirm the presenter and guest sockets reconnect through the proxy to the same room and question. Check that the deadline did not reset and submitted votes were counted once.
4. End the game and confirm neither guest can read a score. On the presenter page choose **Release scores**. Each guest who answered uses **View my score** and sees only their own expected total. Record the release digest, room state transitions and observed outcomes, excluding PINs and participant credentials.
5. Run `corepack pnpm deploy:checklist --game-show`, adding other enabled component flags as needed. Answer the Game Show prompt against the rehearsal evidence. A failed or missing attestation prevents readiness.

## Required operational commands (to be implemented)

```
./scripts/doctor
./scripts/install
./scripts/start
./scripts/status
./scripts/backup
./scripts/verify-restore --isolated
./scripts/upgrade --preflight
./scripts/rollback --plan
./scripts/incident-diagnostics --redacted
```

All operations must be idempotent where possible, emit structured logs and safe exit codes, and avoid destructive changes without explicit approval. Provide Windows-administrator access through a browser; host-side scripts may execute through an approved Linux runner.

## Upgrade safety

- Verify signed images, SBOM, vulnerability results and release compatibility; test schema migration against a restored anonymised copy.
- Capture recoverable backup, snapshot relevant config, stage canary/blue-green update where infrastructure permits.
- Run smoke tests and inspect latency/errors/queue lag. Automatically halt rollout on failed gate; application rollback may NOT reverse committed database migrations or external side effects. Use reviewed forward-fix/restoration plan.
- Preserve audit events and operator approval. Public release notes must identify schema compatibility and retention behaviour.

## Disaster recovery

Set and approve actual RPO/RTO after a measured restore drill. Backups need separate encryption keys, access controls, retention, off-host storage and test restores. Recovery must reapply disposal tombstones for records whose live retention expired before a backup was created. Periodically exercise incident runbooks.

## Public exposure policy

Expose only necessary HTTPS survey endpoints and appropriately protected administrative routes. Do not expose PostgreSQL, Redis/queue, internal metrics, exception traces, server banners with precise versions, secrets or maintenance interfaces. Security is verified by testing rather than relying on obscurity.

### Preparing a research rehearsal

For a synthetic research rehearsal, prepare a scoped University creator, a separate system administrator, an externally cleared fixture protocol and published quantitative items. Run the participant and withdrawal journeys and the pre-withdrawal backup restore before assessing research readiness. Assign an authorised restore operator. Arrange independently recoverable copies of current hold decisions and withdrawal and disposal ledgers. Rehearse restoring holds first and reconciling withdrawals and disposals before reopening collection. [Research study setup and recovery](RESEARCH_STUDIES.md)

### Authorising response limits

Migration 041 preserves existing published links and defaults the response-limit tool to All eligible creators. In Admin Settings, select **Public survey response limits** and choose Disabled, University creators, or Approved users and groups to narrow access. Each grant applies to the selected workspace. An approved public sign-in can use a local group grant there. Entra group grants require verified University membership. Changing the policy governs future limited publications. Existing limits and retries continue to work, and eligible creators can still publish an unlimited public survey.

Use the matching application and migrated database. An older application cannot evaluate a restricted mode when registering a new cap and will reject that publication. During rehearsal, open the publication form with a synthetic creator, revoke permission before submitting, verify rejection, and check that an earlier limited link still honours its original receipt.
