# Independent synthetic research review

The standards and specification reviewers inspected the implementation at `ad0e9a3bdfd533eabf511198812d6884243f4f7b`. Each reviewed components authored by other contributors. The study used synthetic identities and observations.

| Finding | Expected behaviour | Regression coverage |
| --- | --- | --- |
| A held withdrawal initially erased protected observations. | Revoke links and exclude withdrawn records from exports immediately, preserve held records, then erase eligible rows after release. | PostgreSQL checks the exported row count and the underlying physical records, including after restoring an older archive. |
| The first retention form relied on a workspace default. | Require the researcher to enter a positive period within the workspace limit. | Chromium checks blank and zero inputs, persists 14 days and reloads the study. |
| Adding two values of `1e308` overflowed before calculating their finite mean. | Preserve representable means and cancellation and reject configurations whose required sum cannot be represented. | Golden unit cases and an independent R reader exercise same-sign and mixed-sign values. |
| A failure in the expiry worker prevented withdrawal cleanup from running and left a healthy heartbeat. | Run independent queues, report their health and retry. | A dedicated PostgreSQL fault test exercises containment and recovery. |
| Measurement levels in SAV files were inferred from the presence of value labels. | Preserve the intended measurement level independently of labels. | A continuous numeric observation can have endpoint labels and an ordinal rating can have none. |

The authorisation review traced workspace and University session checks, admin user/group grants, participant link issuance and revocation, export filtering, hold lock ordering and operator-only replay. The participant form receives collection fields and wave completion. The same withdrawal filter governs the export size check and dataset construction.

## Remaining validation boundaries

- An exported file is an independent copy. The University's handling process must account for prior downloads after withdrawal.
- Small longitudinal cohorts can be indirectly identifiable from their observations. Database administrators can also correlate restricted metadata.
- The compatibility examples cover JASP and R. A department requiring commercial IBM SPSS Statistics or a different native import environment should open its approved instrument and review its variable dictionary there.
- The University must validate actual Entra claims, MFA, departmental grants, research protocols, instrument rights, restore custody and retention periods before live use.
- Concurrent export memory and performance on institutional study sizes require deployment-specific validation. The synthetic synchronous export is limited to 10,000 rows and 250,000 analytical cells.
