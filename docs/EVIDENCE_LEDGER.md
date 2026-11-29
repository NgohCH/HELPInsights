# Verification evidence ledger

## ENG-016 synthetic quantitative studies

Final research revision `66a606441a773c142478141feadcbf91cf8bbd20` passed 90 unit tests, 133 real PostgreSQL and HTTP tests, two security checks and 90 Chromium journeys on Windows and in GitHub source and PR runtimes. The signed study export reproduced both scores in JASP and R. The final browser regression observed a genuinely queued job before cancelling the wait, then verified worker completion without a download. [Commands, results, UI and samples](../evidence/ENG-016-studies/66a606441a773c142478141feadcbf91cf8bbd20.md) · [Defects and remedies](../evidence/ENG-016-studies/review.md)

The initial candidate `ad0e9a3bdfd533eabf511198812d6884243f4f7b` passed 87 unit, 131 PostgreSQL/HTTP, two security and 90 Chromium checks in the complete hosted runtime. The runner confirmed disposable volume cleanup. Independent JASP and R reads of the browser archive reproduced two waves and scores of 2.5 and 3.5. Review identified further changes before acceptance. [Hosted runtime](https://github.com/NgohCH/HELPInsights/actions/runs/46220286342) · [Preflight and criteria](../evidence/ENG-016-studies/criteria.md) · [Native import](../evidence/ENG-016-studies/native-import.md) · [Review findings](../evidence/ENG-016-studies/review.md)

For each PR record the exact revision, environment, image digest, commands and exit codes, migration checksum, browser and direct SQL assertions, fault or restore checks and independent reviewer findings.

## 2026-11-27 environment entry gate

Runner Microsoft Windows NT 10.0.26300.0. Repository `NgohCH/HELPInsights`, `main`, SHA `5d5e443d13328a07a71810cd90eb3a9785a3c902`.

| Command | Result | Observed evidence |
| --- | --- | --- |
| `git status --porcelain`, `git rev-parse HEAD`, `git ls-remote --exit-code origin refs/heads/main` | PASS | Clean checkout. Local and GitHub main returned the recorded SHA. |
| `gh auth status`, `gh repo view NgohCH/HELPInsights --json viewerPermission --jq .viewerPermission` | PASS | Exit 0. NgohCH authenticated and repository permission was ADMIN. |
| `docker context show`, `./scripts/preflight.ps1` | PASS | Exit 0. Context desktop-linux, Git 2.56.0.windows.4, Docker Engine 29.9.2, Compose v5.6.1, Node v24.22.1 and Corepack 0.36.0. |
| `./scripts/test-postgres.ps1` | PASS | Exit 0. Official postgres:16-alpine pulled. Healthy project survey-preflight-83421fd356fb. CREATE TABLE and INSERT 0 1. PostgreSQL restarted and returned the expected before_restart row. Container, network and volume were removed. |
| `docker image inspect postgres:16-alpine --format '{{index .RepoDigests 0}}'` | PASS | postgres@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d |
| `python scripts/validate_docs.py` | BLOCKED_ENVIRONMENT on host Python | Exit 1. Python 3.15.2 lacks PyYAML. The documentation CI pins Python 3.12. Verify with isolated Python and PyYAML. |

The default sandbox denied access to the local Docker named pipe and GitHub API. The scoped preflight outside the shell sandbox recovered both checks. The PostgreSQL smoke used a dedicated unexposed Compose network and disposable volume. Application, browser and restore checks are tracked separately.

## ENG-001 and ENG-002 development runtime

- Tested revision `07c70a4627556bf6b8684609982289ae2356ea5a`. See the [exact-SHA verification record](../evidence/ENG-001/07c70a4627556bf6b8684609982289ae2356ea5a.md).
- Local runtime passed real PostgreSQL, Chromium, dependency and redacted history scans. The development runner uses pnpm 10.34.9.
- GitHub `rules/branches/main` returned an empty array (exit 0) and classic protection returned 404. The merge and release gate remains blocked.




## First anonymous survey workflow

- Source `838fa64abe0f4bebb515abe666434145304ad662` passed the exact local PostgreSQL, Chromium and export verification. See [the verification report](../evidence/ENG-007/838fa64abe0f4bebb515abe666434145304ad662.md) for commands, findings and remedies.
- Bootstrap GitHub docs-contract and runtime-required checks passed on draft PR #1. The survey draft stacks on that branch.

## Saved draft preview

- Chromium and direct PostgreSQL verification passed at `3f423e7fa94e23b09d3f74d4327c5dc4e49e0d7a`. See [the exact-SHA record](../evidence/ENG-006b/3f423e7fa94e23b09d3f74d4327c5dc4e49e0d7a.md).
- Draft PR #2 GitHub Actions passed for `58d8fc7fddcb1edb3821afd9fa39fc77b49101e3` across [runtime-required](https://github.com/NgohCH/HELPInsights/actions/runs/46008917842) and [docs-contract](https://github.com/NgohCH/HELPInsights/actions/runs/46008917660).

## ENG-008a curated template preview and copy

- Source commit `b494970fcde1e0bec0381a0e316359632fc1b8f5`. Fifteen real PostgreSQL integration tests, two security tests and three Chromium tests passed on the recorded tree. The scoped clone rollback regression and role denials passed. See the [exact-source evidence](../evidence/ENG-008a/b494970fcde1e0bec0381a0e316359632fc1b8f5.md).


## Preview and template integration

- Chromium first reproduced that Preview draft stayed disabled after cloning. The combined creator now keeps the clone response as its saved definition. The repaired browser test checks the copied question and option, return focus, and the private draft SQL record.
- `corepack.cmd pnpm test:stack` exited 0 in disposable Compose project `helpinsights-test-b440bff8f6c3`. Fifteen direct PostgreSQL integration, two security and four Chromium tests passed. The project volume was removed.

## ENG-009a operations development slice

- Tested revision `3bf00776434715cdf34d6c3673ff40ca5363e398` on isolated local PostgreSQL 16.16 and Chromium. The stack passed 14 integration, 2 security and 3 browser tests. See the [exact-SHA verification record](../evidence/ENG-009a/3bf00776434715cdf34d6c3673ff40ca5363e398.md).
- The integration reviewer examined the role boundary and persistence. The findings, fix, and remaining scope are recorded with the test evidence.

## Operations integration

- The combined survey, preview, template and operations stack passed 18 PostgreSQL integration, two security and five Chromium tests. The run verified the seeded 006 upgrade and restore, separate operations role, public survey roundtrip, and disposal of the uniquely labeled Compose project volume.
- `corepack.cmd pnpm test:stack` exited 0 in `helpinsights-test-116d5f3f5fc4`. The local transcript is `runtime-evidence/integration-operations.log`.

## ENG-014 Live Poll lobby slice

- Source revision [d1e5adcc4b09](../evidence/ENG-014/d1e5adcc4b09d8ecea6c880a1ee985a2a023b3ed.md) passed 13 real PostgreSQL integration tests, 2 security tests and 3 Chromium journeys. The live journey captured separate presenter and guest WebSocket frames and recovered the same state after PostgreSQL restarted.
- A disposable run at the source revision verified the 005-to-006 upgrade, an archive restore of the live room and guest records, and the disabled feature response. The release gate remains open.


## Live Poll lobby integration

- Preserved operations migration 006 and assigned lobby migration 007 in the combined development branch. Standalone candidate source and test evidence remain in the original worktree and draft.
- `corepack.cmd pnpm test:stack` exited 0 in `helpinsights-test-22cf96775bcc`. Twenty PostgreSQL integration, two security and six Chromium tests passed. Real presenter and guest lobby sockets, operations persistence, template copy and the survey/JASP roundtrip all ran in the same disposable stack.
## Searchable creator guide

- The PostgreSQL and Chromium suite passed at `476237eb03493f52a09b8a1ad6dff32266b4becb`. See [the verification record](../evidence/ENG-006c/476237eb03493f52a09b8a1ad6dff32266b4becb.md).
- Independent source review prompted two failing browser regressions for lost focus and malformed guide content. The corrected behavior passed both.

## Creator guide integration

- `corepack.cmd pnpm test:stack` exited 0 in `helpinsights-test-8cdfdb56e216`. Twenty PostgreSQL integration, two security and eight Chromium tests passed. The guide's asset recovery and keyboard focus tests ran with the survey, template, operations and Live Poll lobby paths.

## ENG-014b Live Poll host controls

- Source revision [be898f0ceea9](../evidence/ENG-014b/be898f0ceea991afef379b1c1cd8607bc7eb0c5b.md) passed 14 PostgreSQL integration, 2 security and 4 Chromium tests. PostgreSQL accepted one concurrent host transition at the same revision. Chromium confirmed two ongoing sockets and automatic guest recovery to the current revision.
- A seeded upgrade preserved a versioned lobby and its guest, and the archive restore retained a paused session. A connected guest whose capability expired received no newer frame after a committed transition. Scoring, 50-user contention, multi-instance fan-out and release approval remain open.

## Live Poll host control integration

- In the combined branch, migration 008 adds host controls after operations 006 and lobby 007.
- `corepack.cmd pnpm test:stack` exited 0 in `helpinsights-test-9dc6b5905854`. Twenty-one PostgreSQL integration, two security and nine Chromium tests passed. Presenter commands reached the open guest socket and an offline guest recovered current PostgreSQL state.

## ENG-008b workspace review for NPS authoring

- Source commit `cd071f2560308cb185def788b4b8a70c8da6a4d7`. Fifteen real PostgreSQL integrations, two security tests, and three Chromium tests passed. The migration preserved a seeded numeric survey, and the entitlement check denied draft and publication requests once approval expired. See the [exact-source evidence](../evidence/ENG-008b/cd071f2560308cb185def788b4b8a70c8da6a4d7.md).

## NPS approval integration

- Staged source tree df0bf3a814201ce47274d86b0dc2de02692444b8 passed lint, type checking, four unit tests and documentation validation.
- corepack.cmd pnpm test:stack exited 0 in helpinsights-test-ebf3e0cf3134. Twenty-five PostgreSQL integration, two security and ten Chromium tests passed. The test runner verified disposable volumes were removed.
- The combined branch loads NPS approval as migration 009. The approved 0–10 question uses the shared respondent and saved-preview renderer, which preserves the existing template copy and guide flows.

## ENG-010a closed-survey retention and hold guard

- Tested revision `c801b00963a0165c58e468a1723db950bd6dac3f` on isolated PostgreSQL 16.16 and Chromium. The stack passed 18 integration tests, 2 security tests, and 3 browser tests. See the [exact-SHA verification record](../evidence/ENG-010a/c801b00963a0165c58e468a1723db950bd6dac3f.md).
- Real PostgreSQL tests covered authorisation, stale snapshots, deadline and hold boundaries, seeded migration, and archive restore. Scheduled disposal and post-disposal restore replay remain separate acceptance scope.

## Retention integration and active development branches

- Cumulative tree 11d80dd5a630ea2504d8ac7b95310e5a7ab2edb8 includes migration 010. corepack.cmd pnpm test:stack exited 0 in helpinsights-test-85507d00f92d with 29 PostgreSQL integration, two security and ten Chromium tests. Closure stamped the database clock, hold approval and audit were scope-bound, the PostgreSQL archive preserved an active hold, and a stale repeatable-read disposal transaction was denied. The runner verified disposable cleanup.
- GitHub docs and runtime checks passed for retention holds, the read-only disposal preview and synthetic replay, synthetic Registry eligibility, and Live Poll voting. See draft PRs #10–13 and the status table for links.
- The PostgreSQL interruption branch reproduced a fatal 57P01 checked-out client error, then passed 12 PostgreSQL integration, two security and two Chromium tests after the fix. Draft PR #14 records the independent review and exact scope.

## ENG-014c Live Poll voting

- Voting source [95307681e932](../evidence/ENG-014c/164fb832037a2b440918c363e9e2b00a8d37ab25.md) passed 17 PostgreSQL integration, 2 security and 5 Chromium tests. One presenter stream and 50 simultaneous synthetic guests converged to 50 durable ballots with role-filtered snapshots. Closed result checks suppressed small option and nonvoter cells.
- A fresh targeted run on the conditional-admission guard added explicit 400 denial of versions with conditional questions. A seeded migration upgrade, PostgreSQL restore, app restart with same-key receipt, and revocation while a ballot waited on the room lock were observed. Scoring and the remaining release gates stay open.

## Cumulative worker, Live Poll voting and conditional workflow

- Exact source [4a1a20f7aa68](../evidence/ENG-INTEGRATION/4a1a20f7aa68d2d2c29b9c3d5b04a9e45a463f81.md) passed lint, types, four unit, 35 PostgreSQL integration, two security and 13 Chromium tests in helpinsights-test-14c78b66dce6, with verified cleanup. The branch uses migration 011 for voting and preserved the checksummed prior history.
- The exact cumulative stack proved stable template codes, private conditional draft preview, NPS authoring, database restart and JASP-ready export, worker pool recovery and 50-guest vote contention. Independent review confirmed stored-answer exclusion and noted that public survey definitions expose configured prompt text.
- Standalone case handoff, conditional visibility and synthetic consent drafts are PRs #15–17. See the status table for exact scope and review links. Main remains at 5d5e443d13328a07a71810cd90eb3a9785a3c902 both locally and on GitHub.

## ENG-010b disposal preview and fixture replay

- Tested revision `69d42925f30cf2d76b46a2a0fa22c1a617c0b95e` on isolated PostgreSQL 16.16 and Chromium. The stack passed 20 integration tests, 2 security tests and 3 browser tests. See the [exact-SHA verification record](../evidence/ENG-010b/69d42925f30cf2d76b46a2a0fa22c1a617c0b95e.md).
- The running API supplies a read-only preview. Cleanup, rollback, retries and stale snapshot replay were exercised in owned synthetic fixture databases.

## Cumulative lifecycle integration

- Exact source [179289716ac8](../evidence/ENG-010b/179289716ac8f434114e338252965069a75008f7.md) passed 38 PostgreSQL integration, two security and 13 Chromium tests in helpinsights-test-e42d471b89f5. Seeded migration 012 preserved the existing room and migration checksums. The red reproduced an incorrect eligible disposition and a real foreign-key failure. The fixed preview and fixture transaction protect the linked room, all survey derivatives and the tombstone ledger.
- The GitHub docs-contract and runtime-required checks passed on cumulative PR #18 and standalone worker recovery and Game Show PRs #19–20. The clean Windows installer demo passed standalone locally and is drafted in PR #21.

## ENG-015a private timed Game Show

- Source [0de928312a2f](../evidence/ENG-015a/0de928312a2fbef0a8fb8dd90ed6cd32cc0dc9c2.md) verified a private version-pinned fixed scoring rule on real PostgreSQL and recovered the same deadline and receipt over Chromium WebSockets. Full Docker passed 21 integration, 2 security and 6 Chromium tests. The scored archive, seeded upgrade and restart replay passed in the same disposable project.
- The source eligibility guard denied synthetic Registry and Research-consent bindings. Game Show remains opt-in. Results release, rankings, production approval and wider Game Show acceptance remain open.

## ENG-011a synthetic Registry eligibility

- Source commit `e4f63d9b2b24db853c4c08aaecd453e6f56f2687`. Fifteen PostgreSQL integration, two security, three Chromium and five unit tests passed. The Registry-adapter outage and recovery, direct SQL checks, seeded upgrade and absence of eligibility material in response rows passed. This is synthetic test-only and still requires unlinkable one-use collection for production. See the [exact-source evidence](../evidence/ENG-011a/e4f63d9b2b24db853c4c08aaecd453e6f56f2687.md).

## ENG-016a synthetic research consent

- Source commit `7534ff6591239a9ab013a33de17e643198cb386f`. Fifteen PostgreSQL integration, two security, three Chromium and four unit tests passed. Decline left no stored rows. The write-failure recovery stored the answer and separate opt-in atomically, and the seeded upgrade preserved open collection. [Exact-source evidence](../evidence/ENG-016a/7534ff6591239a9ab013a33de17e643198cb386f.md).

## Cumulative student-facing survey policy checks

- Source [2edb7592e419](../evidence/ENG-016a/2edb7592e419c784835df19edeccda79aa3a8511.md) passed 53 real PostgreSQL integration, two security, 16 Chromium and seven unit checks. The runner confirmed disposable cleanup. The exact evidence records failed mixed-policy tests, the SQL parameter-count regression and its repair, independent challenge, and the distinction between synthetic fixtures and the university's external eligibility and research process.
- The guided five-question after-class feedback draft passed GitHub docs and runtime checks in [PR #25](https://github.com/NgohCH/HELPInsights/pull/25). The cumulative disposal guard, private score release and recovery notices passed in PRs #22–24.

## ENG-006d guided after-class feedback

- Exact source `926b185a51e517cdef4845b3e02d13276b400724` passed 35 PostgreSQL integration, 2 security and 15 Chromium tests and confirmed the disposable Compose volume was removed. Keyboard authoring created a private five-question draft, an anonymous respondent submitted to the immutable version, and a concurrent draft edit blocked publication without creating a version or distribution. See the [verification report](../evidence/ENG-006d/926b185a51e517cdef4845b3e02d13276b400724.md).

## Cumulative guided student feedback

- Exact [source evidence](../evidence/ENG-006d/917b489926a779db91a5f43729626fc52092e47f.md) records 53 PostgreSQL integration, two security and 18 Chromium checks, independent review, and cleanup. GitHub docs and runtime passed on [PR #26](https://github.com/NgohCH/HELPInsights/pull/26).

## ENG-018b deployment checklist and ENG-004b delegated institutional OAuth

- Exact source `e55c2f5f7266b1d03d91fb4a92d4df7c871c0add` passed 15 unit, 53 real PostgreSQL integration, two security and 19 Chromium tests. The disposable runner removed its dedicated volume. The report records preflight, commands, test-driven repairs, independent challenges and target release gates. [Verification report](../evidence/ENG-018b/e55c2f5f7266b1d03d91fb4a92d4df7c871c0add.md).

## ENG-003b University browser sign-in for creators

- Exact source `ffc780958277712216a236f5f148cb96d34b66f1` passed 17 unit, 55 real PostgreSQL integration, two security and 20 Chromium checks. The full runner confirmed disposable cleanup. The report records PostgreSQL readiness and upgrade, synthetic identity journeys, disabled mode, repairs, independent challenge and live acceptance limits. [Verification report](../evidence/ENG-003b/ffc780958277712216a236f5f148cb96d34b66f1.md).

- The hosted browser on the initial draft revision could not connect to the disposable provider at localhost. Exact repaired source `1726cb876eb220e808e655d1c1c2a59485782596` passed the same full local checks and cleanup. [Hosted fixture defect and repair](../evidence/ENG-003b/1726cb876eb220e808e655d1c1c2a59485782596.md).

- Hosted Compose logs showed the underlying fixture error: the provider was recreated after port discovery. Exact source `c4a91f719040f946a0552145eddfc7aeec530b3e` now builds before startup and verifies a stable port before every suite. The full local rerun passed with confirmed cleanup. [Root cause and verification](../evidence/ENG-003b/c4a91f719040f946a0552145eddfc7aeec530b3e.md).

## ENG-003c University sign-in for administration

- Exact source `074b44f908e32bff884877562204e8ea4e28a67b` passed 17 unit, 55 PostgreSQL integration, two security and 21 Chromium tests. Disposable cleanup was confirmed. The evidence records the red callback test, role and response-shape checks, restored console before logout and independent review. [Verification report](../evidence/ENG-003c/074b44f908e32bff884877562204e8ea4e28a67b.md).

## ENG-011b University-only admission

- Exact source `ed265d09f18e958fba35c7c7bd70793d78e0d98e` passed 19 unit, 55 real PostgreSQL integration, two security and 22 Chromium tests. Disposable cleanup was confirmed. The report records the red HTTP checks, the repaired Registry error contract, independent review and the limits of synthetic eligibility evidence. [Verification report](../evidence/ENG-011b/ed265d09f18e958fba35c7c7bd70793d78e0d98e.md).

## ENG-008c Admin Settings and template-copy approvals

- Exact source `d65b4c534e0c2e6cd055c062336e991d46a1db36` passed the full PostgreSQL and Chromium stack and disposable cleanup. The report records the Registry socket failure and rerun, administrator and group checks, audit assertions and review. [Verification report](../evidence/ENG-008c/d65b4c534e0c2e6cd055c062336e991d46a1db36.md).

## ENG-008d research consent policy, Entra group claims and integration management

- Exact source `9fae05a0e4ecea35e4e01b0ff266b02a44c94c52` passed 22 unit, 60 real PostgreSQL integration, two security and 26 Chromium tests. The local and hosted disposable stacks confirmed volume cleanup. The report records the earlier interrupted runs, authorization defects and repairs, seeded upgrade and archive evidence, independent review and live acceptance boundaries. [Verification report](../evidence/ENG-008d/9fae05a0e4ecea35e4e01b0ff266b02a44c94c52.md).

## ENG-006e connected creator workspace

- Application source `fd78d6e1ea1e39d9eded15b2ff9a2f96d4f8e176` passed 23 unit, 60 real PostgreSQL integration, two security and 33 Chromium tests. The corrected Game Show frame test also passed. The record includes baseline defects, review repairs, earlier interruptions and disposable cleanup. [Verification report](../evidence/ENG-006e/fd78d6e1ea1e39d9eded15b2ff9a2f96d4f8e176.md).

## ENG-006f saved draft multipage editing

- Application source `b06b1ba61e02143b02a05565b4ee11bd990d1dd3` passed 27 unit, 60 real PostgreSQL integration, two security and 34 Chromium tests. The report records the failing baseline, corrected live-region announcements, exact-source CI and disposable cleanup. [Verification report](../evidence/ENG-006f/b06b1ba61e02143b02a05565b4ee11bd990d1dd3.md).

## ENG-006g publication from saved surveys

- Application source `2adf2c09d2ec74710b96b66276f284e3a4e69b2f` passed 27 unit, 60 real PostgreSQL integration, two security and 36 Chromium tests. The report records the delayed-response regression, keyboard focus, stale University-only draft refusal and disposable cleanup. [Verification report](../evidence/ENG-006g/2adf2c09d2ec74710b96b66276f284e3a4e69b2f.md).

## ENG-013b answer-label piping

- Application source `2e504170e38511ad431da4937a665e01b5b9db18` passed one focused PostgreSQL integration test, two Chromium journeys and ten selected model and regression tests locally. Full local and hosted runtimes and independent review passed. The record covers picker scaling, hidden-answer clearing and rollback requirements. [Verification report](../evidence/ENG-013b/focused-runtime.md).

## ENG-015b live presenter recovery

- Source `06d4b3ef680357f3c5c94b35d43c9ac4ae140c3b` passed the full hosted runtime. The recorded local browser tests used the original room, PostgreSQL and the existing guest WebSocket, with independent review of authority and focus. [Verification report](../evidence/ENG-015b/06d4b3ef680357f3c5c94b35d43c9ac4ae140c3b.md).

## ENG-015d Classroom Learning

- Exact source `4216abcf278cf826326cf9264fd01b6cd615f89f` passed four focused real PostgreSQL and two Chromium tests locally with both synthetic identity providers. The full hosted runtime passed 33 unit, 72 PostgreSQL integration, two security and 58 Chromium tests. The report records the missing launch red, public approval fixture correction, UTF-8 request boundary, private feedback and migration and retention checks. Full local cumulative verification remains open. [Verification report](../evidence/ENG-015d/4216abcf278cf826326cf9264fd01b6cd615f89f.md).

## ENG-012a case handoff in the cumulative workspace

- Final verification revision `bf7e55c03766c98f7e8fa31b7f8ab4423d85e368` passed the full hosted runtime. Focused local evidence records the seeded upgrade, reviewer and basis checks, duplicate approval, redacted receipt and held-response UI repair. [Verification report](../evidence/ENG-012a/9534446e740e6858958cdff0b59a5559ff03397d.md).

## ENG-017b worker recovery notices in cumulative Operations

- The baseline reproduced the missing authenticated route and inbox under both development and University sign-in. Exact source `410214be21bea475ebe0308a9a794eb4d3a0b8b9` passed three focused PostgreSQL tests and two Chromium journeys locally, and 40 unit, 79 PostgreSQL integration, two security and 64 Chromium tests on GitHub. The seeded upgrade preserved migration 028 and the existing worker incident. University viewers and public creator sessions received no notice access. [Hosted runtime](https://github.com/NgohCH/HELPInsights/actions/runs/46154422149) · [Verification report](../evidence/ENG-017b/410214be21bea475ebe0308a9a794eb4d3a0b8b9.md).
- On 2026-11-28, the review regression reproduced focus loss after Enter and newer acknowledged history crowding the older unread notice out of the 100-item inbox. Exact repair `1c24a4d7e66908f2c17fbd0892f36f43b453f820` passed four PostgreSQL integration and two Chromium tests. Both follow-up stacks confirmed disposable cleanup. The exact repaired hosted runtime passed 40 unit, 80 PostgreSQL integration, two security and 64 Chromium tests. Full local cumulative verification remains open. [Review evidence](../evidence/ENG-017b/410214be21bea475ebe0308a9a794eb4d3a0b8b9.md#2026-11-28-keyboard-focus-and-unread-priority).
- The exact recovery-notice review repair 1c24a4d7e669 passed the full hosted suite and confirmed disposable volume cleanup. [Verification](../evidence/ENG-017b/410214be21bea475ebe0308a9a794eb4d3a0b8b9.md).

## Cumulative synthetic workspace

- Exact application source `b6ac3e48c721c8aefb481177f25a686f86e896a5` passed ten focused Chromium workflows in one real PostgreSQL and WebSocket stack. [Cumulative verification report](../evidence/ENG-INTEGRATION/b6ac3e48c721c8aefb481177f25a686f86e896a5.md)
- [Versioned reporting](../evidence/ENG-007c/b4df81598781914738f88aa7d4589de2df9ca2a2.md) passed its complete local and hosted runs after the earlier local socket resets.
- [Worker recovery](../evidence/ENG-017a/7e455f94fe8baad7c3a5f5851e87cd29a869c068.md) passed focused local database, restore and Chromium, and a full independent hosted run.

- The complete local and hosted cumulative gates passed on exact revision `3c7303e9d82a57e3b1940f3067b83a353016d87b`. Each recorded 32 unit, 65 PostgreSQL integration, two security and 43 Chromium tests. [Cumulative verification report](../evidence/ENG-INTEGRATION/b6ac3e48c721c8aefb481177f25a686f86e896a5.md).

## ENG-006h pointer and exact accessible placement

- Focused real Chromium passed eight cases and confirmed PostgreSQL order, metadata and immutable-version preservation. Exact source `7b677e66ccfea09d2cefb3599a5d857f2c37e749` also passed full hosted runtime. [Verification report](../evidence/ENG-006h/7b677e66ccfea09d2cefb3599a5d857f2c37e749.md).
- Exact test repair fb2ebaf06ecc583cf24b74c7f076501749c63598 passed ten affected PostgreSQL tests and the full local and hosted gates. The expired loopback socket, fresh connection remedy and confirmed cleanup are recorded in the [verification report](../evidence/ENG-006h/7b677e66ccfea09d2cefb3599a5d857f2c37e749.md).

## Combined public and University creator workspace

- Exact a919eed081c5fa5aa9771bc65d1ce4b0f1347c42 passed 33 unit, 68 real PostgreSQL integration, two security and 56 Chromium tests locally and on GitHub. The public JASP download has a matching version and attributed audit, and both disposable stacks confirmed volume cleanup. [Independent review, red results and passing verification](../evidence/ENG-INTEGRATION/a919eed081c5fa5aa9771bc65d1ce4b0f1347c42.md).
- Focused and hosted component evidence covers [saved live recovery](../evidence/ENG-015c/13f170e88672475fd6a8c07736ebb899c8821b76.md) and [approved public creator sign-in](../evidence/ENG-003d/4d9e6cb86d6f11eccfc17bc50bfb914b4b32afec.md).

## Combined Classroom and public administration

- Exact source 572f0a6f2f05240f4741f7d9daa300909ae98f03 passed 40 unit, 76 real PostgreSQL integration, two security and 62 Chromium tests locally and on GitHub, with confirmed volume cleanup. [Verification, component records and review findings](../evidence/ENG-INTEGRATION/572f0a6f2f05240f4741f7d9daa300909ae98f03.md).

## WP-055 Formal Assessment admission

- Exact source `6ad373418813` passed 40 unit tests, 17 focused PostgreSQL and HTTP tests, and three real Chromium regression journeys. The synthetic learner's two sessions resolved to one durable attempt, still gated by the exact pinned policy. Confirmed disposable volume cleanup. [Exact source evidence](../evidence/WP-055-formal-admission/6ad3734188136352fa24158177bce658d6d1a73c.md).
- Migration 030 keeps Formal Assessment admission separately disabled by default. The seeded upgrade was pending at that revision. The next record covers the admission upgrade and expiry tests. Authenticated answering, delayed results, dedicated browser journeys, and cumulative acceptance remain open.


## WP-055 Formal admission expiry during PostgreSQL waits

- Exact source `1ab3cd64a422` passed 40 unit tests, 14 PostgreSQL and HTTP tests, and three real Chromium regressions. Migration 032 rechecks expiry after row locks and unique insert waits. The observed grant, PIN and session cases denied expired requests, left no new denied write, and preserved a competing committed attempt. The seeded 029-to-030 upgrade preserved prior rows and checksum history. [Exact source evidence](../evidence/WP-055-formal-admission/1ab3cd64a422712b3f8e3577681dadd193aaec4c.md).

## Synthetic operations integration checkpoint

- Exact d2db5b5d80b7 passed 50 unit, 96 PostgreSQL/HTTP, two security and 68 Chromium checks locally. Hosted timing failures, exact fixture repairs, and independent review findings are recorded in the [verification report](../evidence/ENG-INTEGRATION/d2db5b5d80b7f30f0c7a388ec9c627c42a13038a.md). Combined promotion is pending.

## WP-055 Formal Assessment answering and delayed release

- Exact 6763f2421320 passed three real PostgreSQL and HTTP checks and one Chromium journey, with disposable volume cleanup. The red observations and repairs, seeded upgrade and review scope are recorded in the [exact report](../evidence/WP-055-formal-runtime/6763f2421320752e7e54ab4f474c2d771782588f.md).

## ENG-013f Ranking questions

- Ranking passed five focused units and 55 full units. At 129ecab, one PostgreSQL/HTTP and one Chromium workflow passed, including querying the exact older publication after changing its options. [Review and runtime evidence](../evidence/ENG-013f/129ecab.md).

## Date and Formal cohort verification

- Exact aeeaa6a280e9 verified saved and mobile Date authoring, PostgreSQL and the version-bound JASP archive. [Date evidence](../evidence/ENG-013g/aeeaa6a280e990a643ff6b560168faaa16deb31f.md).
- Exact 23bc2db passed a 50-learner Formal cohort, two rounds of durable receipts and selected recovery after restart. [Cohort evidence](../evidence/WP-055-formal-concurrency/23bc2dbb45c4986e4d2e6f0870608da4a9604cab.md).

## Combined synthetic operations and Formal runtime

- Exact abbe0aa55f19 passed 62 unit, 102 real PostgreSQL and HTTP, two security and 72 Chromium checks locally and on GitHub, with verified volume removal and independent review. [Evidence](../evidence/ENG-INTEGRATION/abbe0aa55f194fc1625cb8c8e853f03e88c38407.md).

## ENG-013h Matrix questions

- Exact dc97f74f5dc6 passed 60 units, one real PostgreSQL and HTTP case and two Chromium journeys, with verified volume cleanup. The optional clear defect and remedy are documented. [Exact evidence](../evidence/ENG-013h/dc97f74f5dc66dd128731f09e807e8487bc7c328.md).

## ENG-013i Dropdown questions

- Exact d5a5441b7dd7 passed 66 units, one real PostgreSQL and HTTP case and one Chromium journey, with responsive published collection and older label preservation. [Exact evidence](../evidence/ENG-013i/d5a5441b7dd700f0db96da9f4f2722a44a73742d.md).

## Combined Matrix and Dropdown authoring

- Exact f522b7b60765 passed 71 unit, 104 PostgreSQL and HTTP, two security and 75 Chromium checks locally and on GitHub with confirmed volume cleanup. [Exact evidence](../evidence/ENG-INTEGRATION/f522b7b60765d7e44edb70c2e7ed4b1244512ebc.md).

## Synthetic invitation-only collection

- Exact 59d8d99823b1 passed local seven PostgreSQL/HTTP and one Chromium, and full hosted 63 unit, 109 PostgreSQL/HTTP, two security and 73 Chromium. [Review and exact test evidence](../evidence/ENG-013-invitations/59d8d99823b160796b271c68dd3e009a25c28331.md).
## ENG-018 synthetic first administrator

- Exact source `04d30180d6d1eb12ffacf4377526404243e3c641` passed three focused unit checks and one real PostgreSQL and Chromium synthetic setup rehearsal. The full GitHub runtime passed 65 unit, 102 PostgreSQL and HTTP, two security and 73 Chromium checks.
- Independent challenge identified a weak denial fixture and missing runtime-role function checks. The verified revision observes SQL attempts, asserts function privileges and rolls back after a fault on the completion marker. Concurrent outcome, pre-existing data, actual restart and resource cleanup passed. [Exact evidence](../evidence/ENG-018-first-admin/04d30180d6d1eb12ffacf4377526404243e3c641.md)

## Combined synthetic invitations and first administrator

- Exact source `1d88d4bc92a6f113bbb1bb08b6b39a075b5cbdeb` passed 75 unit, 111 PostgreSQL and HTTP, two security and 77 Chromium tests locally and on GitHub. The prior authoring and invitation code and migrations stayed intact. Both isolated stacks confirmed resource removal.
- Independent integration review confirmed the role boundary and exact additive migration. The acceptance records the remaining same-database invitation upgrade and post-commit acknowledgement questions. [Exact evidence](../evidence/ENG-INTEGRATION/1d88d4bc92a6f113bbb1bb08b6b39a075b5cbdeb.md)

## ENG-013 public survey QR sharing

- Exact source `37f01141d20bf8676050ea23448aae3917454584` passed five local Chromium journeys backed by PostgreSQL. GitHub passed 72 unit, 111 PostgreSQL and HTTP, two security and 77 Chromium tests.
- Independent review found a blocked PNG test image load and a stale editor QR. The corrected journey decodes the downloaded bytes within Chromium, observes network traffic across publication and generation, verifies the exact stored response, and checks republication and collection closure. [Exact evidence](../evidence/ENG-013-qr/37f01141d20bf8676050ea23448aae3917454584.md)

## ENG-013 saved page question randomization

- Exact source `b6572a304cca0495bac7f1a7610772075ecc39e4` passed 74 local units and five PostgreSQL and Chromium journeys. GitHub passed 74 unit, 111 PostgreSQL and HTTP, two security and 77 Chromium tests.
- Release evidence covered stable display and entered answers after an input change, separate dependency assertions, canonical SQL and JASP rows, and the previous publication after republishing. [Exact evidence](../evidence/ENG-013-randomization/b6572a304cca0495bac7f1a7610772075ecc39e4.md)
## WP-054 synthetic multi-question Game Show

- Exact source `638a21892d616b5f201ba4eac5179828420173a7` passed five local PostgreSQL and HTTP and four Chromium and WebSocket tests. GitHub passed 62 unit, 104 PostgreSQL and HTTP, two security and 73 Chromium tests.
- Review challenged the timed cutoff, upgrade from an active earlier room, and legacy saved launch assertion. The recorded repairs verify the exact old deadline and receipt, late answer denial, current launch behavior and real reconnect. [Exact evidence](../evidence/WP-054-game-show-multiple/638a21892d616b5f201ba4eac5179828420173a7.md)

## Combined saved authoring, public QR and timed Game Show

- Exact source `03616e48b65d5e441035dd59ec4705bee03fb05e` passed 77 units, 113 real PostgreSQL and HTTP, two security, and 80 Chromium locally and on GitHub.
- Independent review compared the three verified leaves and the prior migrations. Shuffling respects authored data and the Game Show schedule. The immediate editor shortcut and physical scans remain separate. [Exact evidence](../evidence/ENG-INTEGRATION/03616e48b65d5e441035dd59ec4705bee03fb05e.md)
## WP-053 synthetic live lobby QR

- Exact source `c2a5317b6c4de6d35904f79b34fd04fb2627117b` passed four real local Chromium and PostgreSQL cases with WebSockets. The full GitHub runtime passed 72 unit, 111 PostgreSQL and HTTP, two security and 78 Chromium tests.
- Independent review confirmed explicit submission and the existing admission boundaries. The malformed fragment test observes zero requests, and the eligible presenter can download the PNG. [Exact evidence](../evidence/WP-053-live-join-qr/c2a5317b6c4de6d35904f79b34fd04fb2627117b.md)

## Combined synthetic survey and live lobby QR

- Exact source `2f3e47ad6c1dd88c4d07d10e489596f82fe5111b` passed 77 unit, 113 real PostgreSQL and HTTP, two security, and 81 Chromium checks locally and on GitHub. Both isolated Compose projects confirmed cleanup.
- Independent review verified unchanged migrations, API and admission rules, plus both creator QR surfaces and the authored Game Show timing. Verification notes cover physical scanners, other QR modes and expiry display. [Exact evidence](../evidence/ENG-INTEGRATION/2f3e47ad6c1dd88c4d07d10e489596f82fe5111b.md)

WP-053 expired lobby QR. Source 4d7efc2 passed three local browser journeys and the full hosted runtime. The expired join returned 403 with zero participant rows. [Evidence and independent review](../evidence/WP-053-live-lobby-expiry/4d7efc29efc0821347f8c1fc9e0dcefe99b23cb4.md)

## WP-054 private Game Show score release

- Exact source `e7184309f1a0387b7a280807b63a504a9005b60d` passed four local PostgreSQL and HTTP cases and one Chromium and WebSocket journey. GitHub passed 62 unit, 108 PostgreSQL and HTTP, two security and 73 Chromium cases.
- Review identified stale presenter authority and an expiry fixture that exceeded the existing database timeout. The reworked authorization and fresh fixture prove expired and revoked requests leave scores sealed. Both disposable stacks were removed. [Exact evidence](../evidence/WP-054-game-score-release/e7184309f1a0387b7a280807b63a504a9005b60d.md)

On 2026-11-29 the live GitHub API reported main at 5d5e443, protection disabled, one write-capable collaborator, and individual ownership. [Release gate](../evidence/ENG-INTEGRATION/main-release-gate-2026-11-29.md)

At f467a8c the hosted runtime passed 77 unit, 117 PostgreSQL/HTTP, two security and 82 Chromium tests. The local run passed 116 of 117 PostgreSQL/HTTP cases before stopping on a closed reused loopback socket in Registry recovery. The first repair c063cb0 still reproduced the closed socket from the preceding fixture. Setting both Registry fixtures to close their own connections passed both focused checks, including the actual provider stop/restart, with volume cleanup for helpinsights-test-efa07e62511d. [Hosted baseline](https://github.com/NgohCH/HELPInsights/actions/runs/46202196329)

WP-054 cohort at a11ff49. PostgreSQL stored 100 attempts. The local cohort and Chromium journey passed with isolated cleanup. [Exact evidence](../evidence/WP-054-game-cohort/a11ff492031ae2e3e854034135a5382ad44377d9.md)

WP-054 presenter recovery. Source 7a6ec78 passed four PostgreSQL/HTTP cases and the real two-question Chromium journey. [Exact evidence](../evidence/WP-054-game-score-release/7a6ec78e48ccb0233c5ddaf9ac72436771ca9207.md)

WP-054 presenter keyboard recovery. Revised keyboard handoff and private-score restart passed alongside four database tests. [Exact keyboard evidence](../evidence/WP-054-game-score-release/6be03d97033d4c579062e0896c6802561f8ac4fe.md)

ENG-013 public survey response limit. Revision 73accd4 passed concurrent submission, invalid input, migration and restore checks. [Verified local response limit](../evidence/ENG-013-response-cap/73accd4dd1f33a237730afbe66087a05248e0388.md)

ENG-013 administrator policy for response limits. Source `e409c11` passed 75 unit, five local PostgreSQL/HTTP and three Chromium tests. The upgrade retained filled quotas and receipts; a revoked public creator grant prevented creation of a new limited version. [Commands, corrections and review](../evidence/ENG-013-response-limit-policy/e409c11244a06cf1120f22f5e1e430c5bc6e6969.md)

ENG-013 initial publication at `3983e89` passed 75 unit, five local database/API and three Chromium tests. The browser exercised first and saved publication, quota enforcement, a revoked grant and failure to refresh permission. [Commands, results and review](../evidence/ENG-013-first-publish-limit/3983e89add733be2fe3dfc699251f8867550bd7c.md)

ENG-013 delayed permissions at `f9863cc` passed 75 unit, five local database/API and one two-workspace Chromium test. The test delayed real permission results in both directions and asserted the stored publication settings. [Commands, results and review](../evidence/ENG-013-workspace-limit-switch/f9863ccca193460decadc639b6c7166b9c03a34d.md)

The full hosted gate at 73accd4 passed 75 unit, 115 PostgreSQL/HTTP, two security and 78 Chromium tests, with disposable volume cleanup. [Hosted run](https://github.com/NgohCH/HELPInsights/actions/runs/46202061081)

Two synthetic mobile guests scanned the same capped public survey. PostgreSQL stored one answer and the second guest received the expected 409. The independent unlimited QR and export journeys passed. [Local commands and review](../evidence/ENG-INTEGRATION/dc4562a68be8c46c2362abbc57c0eb1c18befdf3.md)

ENG-018 release receipt. The synthetic CLI rehearsal preserved release identity for incomplete, failed and ready states. [Evidence and sample receipt](../evidence/ENG-018-release-receipt/2114c0381b6c5662cf99ea6292a4f8e28215dfc7.md)

## Operations test connections across synchronous fixtures

Two operations tests in the Windows run at `be929a1` lost an HTTP socket. The repair closes connections around the synchronous test fixture setup and explicitly checks readiness after the restart. Windows passed five database/HTTP and three Chromium cases. Full CI on `6b2f4da` passed 80 unit, 122 database/HTTP, two security and 84 Chromium cases. [Commands, review and limitations](../evidence/ENG-017-operations-fixtures/6b2f4dadc4f90a38d3e4b2d153d77b3bd5a82763.md)

## 2026-11-29 owner advance retention notice

Exact source `2d9c1e8e0d83db4aa006a655d945d7a464016e0f` passed two focused PostgreSQL and HTTP tests, a Chromium export workflow, lint, type checking and 75 unit tests. The complete ordered local and hosted suites passed 118 PostgreSQL and HTTP, two security and 79 Chromium tests with disposable volume cleanup. A restored database preserved the notice and its original deadline. Independent review confirmed the existing closure transition rules and the owner read scope. The [evidence record](../evidence/ENG-010-owner-notices/2d9c1e8e0d83db4aa006a655d945d7a464016e0f.md) includes defects, remedies and remaining work.

On Windows, corepack.cmd pnpm test:stack at be929a141f9f633a07bffa5e58360f95a13b0703 passed 114 of 117 PostgreSQL/HTTP cases. The consent publication case in live-game-show.test.ts, append-only incident persistence in operations.test.ts and full inbox ordering in recovery-notices.test.ts each reported UND_ERR_SOCKET before receiving an HTTP response. The runner stopped before Chromium and verified cleanup of helpinsights-test-3f5dca3f7669. The Registry recovery passed on this run. The subsequent fixture changes use fresh HTTP connections across blocking Docker operations and retain every business and database assertion. [Game Show repair](https://github.com/NgohCH/HELPInsights/pull/78) and [operations repair](https://github.com/NgohCH/HELPInsights/pull/82).

Combined candidate 771c615d47d8e3a8735aee9bd28526a1f50541e7 passed 80 unit, 122 PostgreSQL/HTTP, two security and 84 Chromium checks locally and on GitHub. Both stacks confirmed cleanup. [Commands, outcomes, source review and outstanding checks](../evidence/ENG-INTEGRATION/771c615d47d8e3a8735aee9bd28526a1f50541e7.md)

## 2026-11-29 workspace-wide due notices

Source `694f7ad6aebfca7dca39eef3b84049b5520962f3` passed the full hosted suite with 75 unit, 119 PostgreSQL and HTTP, two security and 80 Chromium tests. The focused local PostgreSQL and Chromium checks passed the workspace change and later-page empty-state regression, restored old and new notices, and inspected the indexed read on 4,014 synthetic notices. [Exact evidence and screenshots](../evidence/ENG-010-retention-inbox/694f7ad6aebfca7dca39eef3b84049b5520962f3.md)

## Combined initial publication, permissions and owner retention

The Windows and GitHub source runs for `c7b4f7269c150ae1ea6c64af2991b608f501d266` each passed 80 unit, 125 PostgreSQL/HTTP, two security and 86 Chromium cases, including the operations regressions and migration restore paths. Both runs confirmed disposable cleanup. Independent review found no integration blocker. [Full record and UI walkthroughs](../evidence/ENG-INTEGRATION/c7b4f7269c150ae1ea6c64af2991b608f501d266.md)

## Combined publication permissions and workspace owner inbox

Exact `5988723258b3c6632ab74ac76b5f9ca6c06c39fe` passed 296 tests in each of two independent runs on Windows and GitHub, with confirmed disposal of both PostgreSQL volumes. The migrations matched the previously reviewed files and an independent source review checked the combined UI and access scopes. [Commands, outcomes, limits and UI walkthrough](../evidence/ENG-INTEGRATION/5988723258b3c6632ab74ac76b5f9ca6c06c39fe.md) and [draft PR #90](https://github.com/NgohCH/HELPInsights/pull/90)

On 29 November 2026 JASP Desktop 0.99.0 loaded the synthetic export from dc4562a on Windows. Python zipfile and hashlib confirmed the opened CSV matched the archived responses.csv. The imported column and five values matched the verified survey results. [Screenshot and CSV digest](../evidence/ENG-INTEGRATION/5988723258b3c6632ab74ac76b5f9ca6c06c39fe.md#native-jasp-import)

## 2026-11-29 mixed-column native JASP import

The existing versioned reporting journey at `64c9f60b2906ccd628e61533741fa436aa4ee788` produced an anonymous three-column browser download with five responses, matching their stored PostgreSQL JSON values. Sample commit `25507ed7115a4b0fee1ae99ef38a88bddc50c02e` preserves the exact ZIP and CSV members. Lint, type checking and 80 unit tests passed at that revision. JASP Desktop 0.99.0 on Windows inferred two nominal columns and one scale column. Descriptives displayed four valid values, one missing, mean 1.125, standard deviation 1.199, minimum zero and maximum 2.75. [Golden rows, commands, codebook and screenshots](progress/WP-007.md)

## Synthetic invitation fixture input

At `799de65d71d157fd3b7ba54075e8030a1ab4927a`, the focused Windows Docker check preserved a leading hyphen on standard input and verified the issued invitation against PostgreSQL and Chromium. Both hosted runtimes passed. The source run completed 80 unit, 126 PostgreSQL and HTTP, two security and 88 Chromium tests with confirmed cleanup. [Failure, remedy, commands and independent review](../evidence/ENG-005-invitation-fixture/799de65d71d157fd3b7ba54075e8030a1ab4927a.md) · [Draft PR #91](https://github.com/NgohCH/HELPInsights/pull/91)

The full Windows run on this SHA stopped after two other HTTP fixtures encountered a closed socket. It passed 124 of 126 integration cases, cleaned up its database volume and exited 1. [Affected cases and repair criteria](../evidence/ENG-005-invitation-fixture/test-criteria.md)

The follow-up `3711fe15b164670f1ca56be2284fe4ceb34094d6` passed all nine focused Windows PostgreSQL/HTTP tests, three Chromium journeys and the 296-test hosted runtime. Both affected data integrity cases passed, including their original SQL assertions. [Commands, independent challenge and full run records](../evidence/ENG-005-invitation-fixture/3711fe15b164670f1ca56be2284fe4ceb34094d6.md)
