# Native study import

## Reviewed encrypted export at fb7d96b

The researcher signed in, created a two-wave study, queued a background export and downloaded the [verified research ZIP](verified-study.zip) through its signed URL. SHA-256 was `a810eb53e2abb3840d9aa42753d48a2c33678a76be9c5f0c0b1bec3ba410eb25` for the ZIP and `a6d647408b5d7f1528c0e979d1ddbb241b41f64f5cb1bb88fdebef1ee96ae697` for `research.sav`. JASP Desktop 0.99.0 displayed the same pseudonym and comparison arm in both waves. It treated the rating as ordinal and the clarity item with endpoint labels as scale. The baseline values 4 and 3 produced 2.5. Follow-up values 2 and 3 produced 3.5. R 4.5.2 ran the bundled `import.R` and independently imported the SAV with `foreign::read.spss`, confirming the two rows, seven columns, shared pseudonym, wave codes and both scores. [Native JASP table](jasp-fb7d96b.jpg) · [Researcher workspace](research-workspace.png) · [Participant form](research-participant.png)

## Initial synthetic archive

The [browser-downloaded study archive](synthetic-study.zip) contains two synthetic observations and seven analytical columns. Its SHA-256 is `d14637b7517d772889b47ad31271d007cbd8a674d3a0a32bcb3c7b97c8f2b698`. The extracted `research.sav` has SHA-256 `92b7622744a7fe8af55ffcc28ccd0dbfd97fbcd6137165f66e4f3340c2b5da0e`. The browser journey compared both publication hashes in the manifest with PostgreSQL.

JASP Desktop 0.99.0 on Windows opened the extracted SAV. The Baseline and Follow-up rows had the same pseudonym, pinned publication and comparison arm. Their inputs were 4 and 3, then 2 and 3. The displayed adjusted scores were 2.5 and 3.5. [Native JASP table](jasp-study.jpg)

An offline R 4.5.2 container ran the archive’s `import.R` and independently read the same SAV using `foreign::read.spss` with value labels disabled. It verified two rows, seven columns, one shared pseudonym, wave codes 1 and 2, the same numerical arm code on both rows, and both adjusted scores. The reader image digest was `sha256:c84d2d97cb9c4d895b219d83a5fd480302a6ad0d2fd449f3cda7978583909a02`. The automated golden dataset additionally exercises missing values, multiple participant keys and distinct published versions. [Independent reader results](../ENG-RESEARCH-EXPORT/results.md)

This sample exercises the SPSS interchange format through JASP and R. A commercial IBM SPSS Statistics desktop session was outside this run.
