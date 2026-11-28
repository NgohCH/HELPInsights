# Multiple Choice questions

A general survey can collect more than one choice for a question using native checkboxes. The shared definition works in saved authoring, saved preview and published response collection. A published question holds stable question and option codes. PostgreSQL stores each answer as an array of selected codes in the published option order, so retry payloads with identical selections compare consistently.

The canonical question has type `multiple_choice`, two to twenty options and the existing required flag. A required answer needs at least one valid unique code. Empty optional selections are omitted and unknown or duplicate codes are invalid. Multiple-choice questions can follow existing visibility and title rules that depend on an earlier single choice. They cannot become a visibility or title controller. Existing Classroom and Game Show mode compatibility remains single choice.

JASP archives produce one binary variable per option named `question_code__option_code`. Each answered response gets 1 for a selected option and 0 for an unselected option. A missing answer leaves all of that question's columns blank. Multiple-choice option codes use lower-case machine-readable codes. Canonical validation refuses generated column collisions, names over 64 characters and layouts exceeding 1,000 physical export columns. This width matches the previous maximum question count. Existing survey types and existing versioned exports keep their established shape. Codebook descriptions preserve the option label and binary meanings. Ordinary privacy thresholds apply to selected and unselected result counts.

## Verification

- [ ] Observe failing unit tests for definition validation, selection normalization and the isolated JASP shape.
- [ ] Add canonical definition, answer parsing and export columns. Pass focused tests before adding UI.
- [ ] Run real PostgreSQL paths for publication, invalid duplicate and unrecognised codes, order-independent retry, old-version collection and grouped privacy-preserving counts. Check request and response schemas.
- [ ] Use the existing saved editor to create a Multiple Choice question, select checkboxes in draft preview, publish, respond in Chromium, view permitted data and inspect the downloadable version-bound JASP ZIP. Multi-select appears in saved editing and respondent paths. Confirm desktop keyboard and mobile touch using the same accessible input.
- [ ] Complete full local and hosted gates, independent review, exact SHA evidence and disposable cleanup before PR promotion.
