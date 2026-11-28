# ENG-013 Date questions

This slice covers Date questions in ordinary saved surveys, consistent with the Stage 1 question families in [Architecture](../../docs/ARCHITECTURE.md).

- An authorised creator can add a Date question to a saved draft, preview a labelled native date input, and publish that definition. Existing stable question identifiers and version binding still apply.
- Accept only Gregorian calendar dates as unchanged ASCII `YYYY-MM-DD` strings for years 0001 through 9999. Reject impossible dates, year zero, noncanonical spelling, whitespace, date-times, offsets, and non-string values. Check leap-year and century boundaries. No timezone conversion applies.
- An optional blank control contributes no answer. An omitted required date and an explicitly supplied noncanonical value are rejected before persistence.
- Confirm real PostgreSQL stores exact strings and no rows for invalid submissions. Existing survey reports expose only privacy-filtered response counts and never list individual dates. An unauthorised workspace member receives no report.
- JASP exports one text column per Date question with the question's stable code, ISO date text and blank missing values. The codebook identifies the format and exact survey version. Exporting an older version still gives that version's date data.
- Start with an observed failing unit test. Run the real PostgreSQL and mobile Chromium regressions and the full stack before feature promotion. The browser journey uses a locale and timezone distinct from the stored date representation.
