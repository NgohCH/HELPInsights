# Native study import

The [browser-downloaded study archive](synthetic-study.zip) contains two synthetic observations and seven analytical columns. Its SHA-256 is `d14637b7517d772889b47ad31271d007cbd8a674d3a0a32bcb3c7b97c8f2b698`. The extracted `research.sav` has SHA-256 `92b7622744a7fe8af55ffcc28ccd0dbfd97fbcd6137165f66e4f3340c2b5da0e`. The browser journey compared both publication hashes in the manifest with PostgreSQL.

JASP Desktop 0.99.0 on Windows opened the extracted SAV. The Baseline and Follow-up rows had the same pseudonym, pinned publication and comparison arm. Their inputs were 4 and 3, then 2 and 3. The displayed adjusted scores were 2.5 and 3.5. [Native JASP table](jasp-study.jpg)

An offline R 4.5.2 container ran the archive’s `import.R` and independently read the same SAV using `foreign::read.spss` with value labels disabled. It verified two rows, seven columns, one shared pseudonym, wave codes 1 and 2, the same numerical arm code on both rows, and both adjusted scores. The reader image digest was `sha256:c84d2d97cb9c4d895b219d83a5fd480302a6ad0d2fd449f3cda7978583909a02`. The automated golden dataset additionally exercises missing values, multiple participant keys and distinct published versions. [Independent reader results](../ENG-RESEARCH-EXPORT/results.md)

This sample exercises the SPSS interchange format through JASP and R. A commercial IBM SPSS Statistics desktop session was outside this run.
