# ENG-003d approved public creator sign-in

Focused local verification of source `4d9e6cb86d6f11eccfc17bc50bfb914b4b32afec`, tree `4f311349b9d4e3d9f36d9471bd548097db668abf`, on `feat/public-creator-sign-in`. The source is based on `5b7f002c5e92719ce1a9ec5f4564f4c31acd05bd`.

## Provisioning and access

The disposable fixture seeds an approval that binds a signed alternate issuer and subject to an existing user in one workspace. That user needs current owner or editor authority. A trusted database operator can create an approval or record its revocation under a verified system administrator's account. Migration 025 keeps the grant and revocation attribution and requires a new record for reapproval.

The existing Admin Settings individual and group grants manage tool access. Public identity approval uses the separate operator process in this slice. A managed public identity approval and revocation workflow in Admin Settings remains a separate slice. Production provider selection, onboarding, MFA acceptance and release approval remain open.

Public browser sessions can author ordinary surveys and use general workspace tools when the workspace role and tool policy allow. Public Live Quiz hosting is outside this first ordinary-workspace release. University participation, research tools and system administration continue to use their own credential checks.

## Test-first and independent review

- The baseline `corepack pnpm test:stack` on `helpinsights-test-c40661a3073f` passed 65 PostgreSQL integrations, two security checks and the 43 existing Chromium tests. The three new public sign-in tests returned 404 where the expected sign-in redirect was 303. The isolated volume was removed.
- An initial focused candidate run on `helpinsights-test-4bd5de4e2406` passed six integrations, two security checks and five Chromium tests, including the ordinary creator roundtrip. The app container restart changed its ephemeral Windows loopback port. Later browser requests hit the old port and refused the connection. The repaired browser test restarts PostgreSQL with the app origin stable. The isolated volume was removed.
- Independent review identified that the Operations page treated a valid public profile as a University session. Three targeted Chromium cases on `helpinsights-test-42962894b25e` showed the incorrect University sign-out and retention controls in Operations and retention. Admin Settings already kept its private controls behind the University API and passed. Operations now checks the browser's session kind before rendering institutional controls. The isolated volume was removed.

## Exact-source results

- `corepack pnpm lint`, `corepack pnpm typecheck`, `corepack pnpm test` and `git diff --cached --check` exited 0. The unit suite passed 33 tests. The OpenAPI YAML parsed and contained 17 explicitly supported public-cookie operations.
- The local scoped runner `node runtime-evidence/public-creator-focused-stack.ts` used the standard Compose test isolation and completed with exit 0 on `helpinsights-test-1bee5d64dd56`. It passed six PostgreSQL integrations, both security checks and 14 Chromium tests. The runner removed containers, images, network and the labeled PostgreSQL volume.
- Windows build 26300, Git 2.56.0.windows.4, Docker Engine 29.9.2, Compose 5.6.1, Node 24.22.1, Corepack 0.36.0, pnpm 10.34.9 and Playwright 1.65.1. Chromium was 159.0.8154.6. PostgreSQL used the pinned `postgres:16-alpine` digest `sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d`. The app manifest list was `sha256:0230318aba856d11cfd649eb59ebb0641737b022a62a11b659cd3f0b4bd6c9a9` and the public provider manifest list was `sha256:00e924763ab303606b66f71f1ce0a9c83c08abbcfe8a943196df00299f76b487`.
- Migration 025 SHA-256 is `27052f28a970f7cd644f2ba9779d52e3149cd00a7004e478e7d0328ac842362a`. The seeded 024 upgrade preserved earlier checksums and both kinds of existing sessions, reapplied cleanly and denied identity table reads and public session issuance to the unprivileged app role.
- Chromium completed signed public OIDC, ordinary survey publication, an anonymous response in a separate browser context and visible results. Direct SQL returned `open|1|1` for audience, publication version and response count. The browser denied a valid same-origin Live Poll host request. The same actor could read and download a completed synthetic research export through a separately permitted credential and received 404 for both under the public cookie.
- An unapproved subject, wrong issuer, wrong audience, wrong nonce, wrong signature and expired identity token failed. An established browser session survived a real PostgreSQL restart, then failed after approval revocation or a downgrade to viewer. Reapproval left the old proof invalid. Same-browser provider switches revoked the previous proof, mixed valid browser cookies failed closed, and exact-origin sign-out revoked the public proof. A mismatched `Origin` blocked writes.

The local transcript and restricted synthetic traces remain in the isolated worktree under `runtime-evidence/task-7-focused-green.log`, `runtime-evidence/task-7-candidate-review-red.log`, `runtime-evidence/task-7-operations-red.log` and `runtime-evidence/task-7-operations-red-traces/`. The exact hosted runtime passed 33 unit, 66 real PostgreSQL integration, two security and 49 Chromium tests. It confirmed volume cleanup for `helpinsights-test-0d823c2a45c5`. The [runtime](https://github.com/NgohCH/HELPInsights/actions/runs/46149010500) and [documentation](https://github.com/NgohCH/HELPInsights/actions/runs/46149010536) checks both passed on the same source. The full local combined gate remains in progress.

## Recovery boundary

To withdraw public sign-in across a deployment, remove its provider settings from each app instance and keep migration 025 in place. To withdraw one person's access, record an attributed revocation. Authorization checks starting after that commit deny the grant. An operation that already passed its authorization check can finish. The focused run exercised database restart recovery; app restart and multi-instance sign-in routing remain outside that recovery result.
