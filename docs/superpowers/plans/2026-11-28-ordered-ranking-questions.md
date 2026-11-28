# Ordered Ranking questions

ENG-013 adds Ranking to ordinary saved anonymous surveys. The canonical type is `ranking`. A question keeps two to ten unique options with immutable machine codes and editable labels. The saved editor starts with two options and can add or remove choices within those bounds. Existing option codes survive wording edits, draft saves, and publication version changes. Ranking can follow an existing single-choice visibility rule. It does not control branching or title piping, and it does not become a Live Quiz question.

An answered question submits exactly one complete ordered permutation of the published option codes. The shared preview and server reject a missing required ranking, any partial ranking, duplicate or unknown choices, and scalar values. A blank optional ranking contributes no answer. The browser shows blank-default, labelled native rank controls in authored position order. Each position is explicitly chosen. The submitted permutation is stored in PostgreSQL in respondent order. A retry with the same permutation returns the original receipt. A different permutation conflicts under the same key.

A version-bound JASP archive stores one value per position in columns named `question_code__rank_1` through the final position. Each cell contains the published option code. Optional unanswered questions leave the full position group blank. The codebook maps each position column's nominal option codes to published labels. Column names must remain unique, at most 64 characters, and within the existing 1,000-column export ceiling. The ordinary results page exposes the existing thresholded answered count and no rank-position or permutation categories. Users see only results allowed by their workspace role.

## Test-first criteria

- [ ] The shared runtime unit tests first reject the missing question type. Green must accept 2–10 options, retain ordered codes, refuse partial, duplicate and unknown permutations, and distinguish optional blank from required missing.
- [ ] A real PostgreSQL/HTTP case must first fail when saving a Ranking draft. Green publishes the saved definition, verifies accepted, invalid and replayed submissions with SQL, refuses cross-workspace reports, and ensures a ranking with above-threshold participation discloses no position categories. A newer publication must not move the older report.
- [ ] Chromium must first reach the saved editor and find Ranking missing from the palette. Green authors three options, verifies stable codes across a wording edit, checks keyboard preview with an explicit ordering, publishes, completes the mobile controls and downloads matching version-bound response and codebook files.
- [ ] Verify the relevant local and GitHub checks, document actual evidence and independent review, and confirm disposable cleanup. Ranking uses the existing versioned definition and response JSON and needs no migration or third-party provider.


## Baseline observation

The test-only branch starts at `d2db5b5d80b7f30f0c7a388ec9c627c42a13038a`. On Node 24.22.1, `node --test tests/unit/ranking.test.ts` exited 1. All five tests encountered the unsupported Ranking type before a successful definition could reach ordered collection or export. The real PostgreSQL and Chromium red cases are prepared. Their runtime outcomes remain unobserved.
