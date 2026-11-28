# ENG-013 Dropdown questions

This slice adds the Stage 1 Dropdown family to ordinary saved surveys. Scope follows the [Architecture](../../docs/ARCHITECTURE.md) and the existing saved draft editor.

- Author and preview a Dropdown with a labelled native single-select control and a blank initial option. Accept 2–25 distinct stable option codes. Renaming a label preserves the code. Published versions retain their own labels, order and codes.
- A required Dropdown must contain a value. An optional blank selection is omitted. Accept only one exact string code from the frozen definition. Reject labels in place of codes, unlisted codes, arrays and other non-string inputs.
- Existing aggregate reporting suppresses small option counts and small nonzero unanswered counts. Visible aggregates use the selected publication's labels and codes. A foreign workspace cannot read those reports.
- The JASP bundle contains one nominal variable per Dropdown with selected stable codes, blank missing values and codebook labels for the exported version. Changing the draft labels does not change an earlier export.
- The Dropdown is an ordinary response family. It does not become a live question or a source for conditional visibility or title piping in this slice.
- Observe focused unit tests fail on the baseline. Run the PostgreSQL/API and mobile Chromium tests and full stack before promoting the feature.
