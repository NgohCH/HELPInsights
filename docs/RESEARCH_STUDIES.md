# Quantitative research studies

## Prepare a synthetic study

1. Start the isolated test deployment. The application checks both `NODE_ENV=test` and `HELPINSIGHTS_DEV_RESEARCH_STUDIES=synthetic`. Migration 044 creates the **Research studies** tool with availability set to **Disabled**.
2. In Admin Settings choose **Research studies**. Select **University creators** or **Approved users and groups**. For an individual or group approval, enter the workspace and the approved user or group. Research management also requires a University session and an owner or editor role in that workspace.
3. Publish the quantitative survey versions for the study waves. The instrument picker accepts unconditional numeric, rating and NPS questions from compatible open publications. A restricted, invitation-only, capped or separately consent-bound publication cannot become a participant study form. Each wave records the source version ID and definition hash.
4. Open **Research studies** from the creator workspace. Supply the external clearance reference, study title, arms, assignment seed and wave labels. Add quantitative items and optional scoring scales. Record the external consent-version or instrument-rights references when applicable. Institutional clearance and participant consent are administered through the University's external process. Store reference codes here and retain individual consent records externally.
5. Enter the approved study retention period in days. It must be positive and within the workspace policy. Create the study. Its design and instrument remain fixed. For a different design, create another study. Keep the seed with the protected study protocol so the allocation can be reproduced independently.

## Collect repeat observations

Use an opaque external participant code from the research team. The development fixture uses randomly generated codes. Enrolment assigns a study-specific pseudonym and arm before outcomes are collected. Each participant can contribute one observation per wave. Repeating an identical observation returns its original success, while a different submission for a completed wave is rejected.

A researcher can enter a synthetic observation or issue a private participant link. Share that link only through the approved study process. Reissuing it invalidates the previous link. A participant can reopen the link for a later wave. The form shows the outstanding waves, and the credential is removed from the address bar when the page loads. Blank measurements remain missing and a recorded zero remains numeric zero.

The research dataset is pseudonymous. Ordinary anonymous survey responses stay in their existing collection path. Creating a study from a published instrument never imports the survey's past responses.

## Export and independently check scores

Choose **Download study export** from the authorised research workspace. The ZIP contains `research.sav`, `research.csv`, `codebook.json`, `import.R` and `manifest.json`. Its rows carry the study pseudonym, wave, survey version and coded arm. The manifest records the instrument and scoring versions, source publication hashes, assignment algorithm and seed digest, plus checksums of the data and supporting files.

A reverse-scored value is calculated as minimum + maximum − observed value. The scale uses its configured sum or mean and minimum number of answered items. Insufficient answers produce a missing score. Open the SAV in JASP to inspect the labelled waves and allocation. Run `Rscript import.R` from the extracted directory to read the CSV and check the scores.

The synchronous export supports up to 10,000 observations and 250,000 cells per request, counting the four fixed columns, items and scales. A larger dataset returns HTTP 422 before aggregation. Earlier downloads are independent copies. Apply the study's external handling process to copies after withdrawal.

## Withdraw, dispose and recover

An authorised researcher withdraws a participant using the external code. The operation removes their observations from subsequent exports, invalidates their link and retains a restricted digest so that reuse of the same code cannot recreate the data. An active hold preserves the underlying records in restricted storage until the hold clears. At expiry the study stops accepting observations and exports. The researcher can dispose of the expired study after holds on its pinned surveys have cleared.

For a restore, keep research collection and the retention worker offline while the database operator restores the archive. Recover current hold decisions first, followed by the latest withdrawal and disposal ledgers from separately protected storage. For every restored workspace, replay the current entries through `study_reconcile_tombstones(workspace, batch)` in batches of up to 1,000. Withdrawal entries carry `kind` equal to `withdraw`, `workspaceId`, `studyId` and the 64-character hex `digest`. Disposal entries carry `kind` equal to `dispose` and both IDs. A disposal entry that conflicts with a current hold stops reconciliation and requires a records-owner decision. Call the function with an empty array for workspaces without entries to invalidate restored participant links there as well.

Verify the affected study and participant counts before reopening collection. Issue fresh participant links. Recovery requires current external ledgers because an older database backup cannot establish who withdrew after it was taken. The restore function is reserved for the database operator.
