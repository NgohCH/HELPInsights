# Ranking question focused verification

Exact implementation commit `e19870e5e090108d1ecb8bfe6ec00cd4ecca8424`, tree `ba7f98c3428d4f03b4e9869267bccbdd88ecd037`. Exact application and browser repair source `129ecabcb8161d3489758652ec8686bf16279c16` is recorded in the branch history. Ranking uses ordinary saved survey definitions and PostgreSQL response JSON. It requires no migration or provider.

## Test-first and passing results

- `dea39b0551108fb30f6bc574e6011b3f7ffe65e3` reproduced the missing type in five unit tests, real PostgreSQL/HTTP draft returned 400 instead of 200, and Chromium found no Ranking option in the saved editor. Disposable project `helpinsights-test-4e2ca979f37f` confirmed volume cleanup.
- `e19870e5` passed 55 units, lint, typecheck, web build, OpenAPI parsing and the focused real PostgreSQL test. Chromium's snapshot exposed accessible combobox names, but the fixture's nested-label query did not find them. It was corrected to target that same accessible combobox by role and name. Disposable project `helpinsights-test-4e3aa9a332bc` confirmed volume cleanup.
- `node runtime-evidence/focus-ranking.ts` on `129ecab` passed one real PostgreSQL and HTTP test and one real Chromium journey, with confirmed cleanup `helpinsights-test-7e0130ea9f4e`. A keyboard user selects the first rank. A mobile user orders three options. PostgreSQL preserves the ordered values. After adding an option and renaming an existing one, the downloaded older JASP archive retains the old position columns, labels and manifest.
- PostgreSQL rejected incomplete, duplicate and unknown options, returned the original receipt for an identical retry and denied a conflicting retry. Reports showed thresholded answered counts without permutation breakdown. An unrelated workspace could not view results.

## Review and limits

Independent review found no blocker in the scoped validation, ordering or export contract. The older-version browser test now exercises changed option count and labels. Pending narrower checks include a conditional ranking hidden after entry, a ten-option narrow mobile layout with long labels, and a desktop JASP import. Hosted verification and the later combined gate are tracked separately.

## Hosted verification

The first hosted run repeated the combined Classroom and Live Poll join-budget fixture issue. The branch incorporated the independently verified join-window and completed sign-out fixture changes. Exact 06c4c4464e202c99eeb7845c4ad74905d69bbfbe then passed 55 unit, 97 PostgreSQL and HTTP, two security and 69 Chromium checks with confirmed cleanup helpinsights-test-ce4643d04174. [Hosted result](https://github.com/NgohCH/HELPInsights/actions/runs/46161276476)
