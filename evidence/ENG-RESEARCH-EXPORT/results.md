# Synthetic research export verification

Checked on 2026-11-29 in the isolated research development worktree. The source was under development over Git HEAD `8569ec3b89785032bb690d781b6e8ffb811517b4` when the repeatable native reader command passed.

| Command | Observed result |
| --- | --- |
| `node --test tests/unit/research-analysis.test.ts` | Six passed. The separately packaged SAV reader decoded the original nine variables, all 27 golden cells, variable and value labels, and the zero-row dictionary. Tests checked byte stability under input reordering, checksums, study-only columns, pinned publications and the declared missing-answer policies. |
| `node scripts/research-export-compatibility.ts` | The generated R script recomputed both scores. R 4.5.2 and foreign 0.8.91 imported CSV and SAV with all 27 golden cells, including zero, missing values, two study-only keys and two survey versions. The empty ZIP yielded zero observations and retained all nine fields, plus the labelled arm factor in R. |
| `corepack pnpm typecheck` | Passed. |
| `corepack pnpm audit --audit-level low` | Reported no known dependency advisories at the time of the run. |

The native check uses the official R image pinned to `sha256:c84d2d97cb9c4d895b219d83a5fd480302a6ad0d2fd449f3cda7978583909a02`. The container mounts only the extracted synthetic fixture in read-only mode and runs with networking disabled. The test uses `sav-reader@2.0.8` independently of the `@irbisadm/statfmt@0.1.1` writer.

## Browser download

The Playwright-downloaded study snapshot at SHA-256 `d2281117e6bc3c1287f1842a5173a7c272cd7c4850e1f16d2bfffe7c618c4ada` contained two observations with seven source variables. The independent JavaScript SAV reader and R foreign each returned waves 1 and 2 with scores 2.5 and 3.5. The generated R script independently recomputed these scores from the raw observations. The stored locally generated empty fixture also opened successfully in all readers.

## Defects found during implementation

- The first scoring test failed before the analysis module existed. The first download test subsequently failed before the export module existed.
- An upper-case study UUID changed a deterministic arm allocation. Canonicalizing that UUID before hashing restored the expected arm.
- A raw field named `arm_label` would be replaced by the labelled factor in R. Design validation now reserves this generated name.
- R foreign rejected a SAV produced from the field names `v7_a`, `long_name_one` and `long_name_two`. The SAV writer assigned the same short dictionary name to two fields. Design validation now checks for this actual positional collision. A design using only the first two names remains valid.

The logical size limits are 10,000 participant-wave rows and 250,000 data cells, including the four fixed columns. A local synthetic exercise produced both a 1,893-row by 132-column bundle and a 10,000-row by 25-column bundle. The observed writer times were 402 ms and 462 ms respectively in one Node process. Its high-water memory reading after both runs was 158,916 KiB. These measurements cover one active export.

The independent readers establish compatibility with the exercised R and SAV implementations. Commercial IBM SPSS, native R on other platforms, locale-specific CSV settings and concurrent exports were outside this reader run. The manifest stores the private assignment seed's digest. Reproducing the allocation independently requires the retained seed and study metadata. The exported raw values, pinned definitions and generated R script support independent rescoring without that seed.

## Large numeric scoring regression

Independent review at `ad0e9a3bdfd533eabf511198812d6884243f4f7b` found that averaging two valid inputs of 1e308 overflowed during addition. The focused test reproduced the failure. The scorer now accumulates in exact binary64 units when ordinary addition overflows, then rounds the result after the specified division. A sum configuration is rejected when an allowed subset could produce an unrepresentable SPSS value. The range check takes mandatory answers into account, so a mandatory opposite-signed contribution can bring the total into range.

`node --test tests/unit/research-analysis.test.ts` passed all seven tests after repair. `corepack pnpm typecheck` passed. `node scripts/research-export-compatibility.ts` verified the regular and empty fixtures again, plus three extreme observations. Native R's independently computed means and its SAV reader both returned 1e308, zero and 1e308 divided by three. The complete-case cancellation sum was 1e308, with the two incomplete rows reported missing.
