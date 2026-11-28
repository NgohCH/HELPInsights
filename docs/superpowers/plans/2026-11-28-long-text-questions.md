# Long text survey questions

Long text adds a native multiline answer to ordinary saved surveys. The canonical type is `long_text`. The published server and browser preview use the same validation. A required value needs content. Accepted answers preserve line breaks and use the existing text normalization and formula escaping. The maximum is 5,000 characters. Existing Short text remains 500 characters. The definition and answer use existing versioned JSON, with no migration.

- [ ] Observe failing shared-definition and export unit tests before support.
- [ ] Verify an older or current saved survey can add Long text by keyboard and preview a textarea. Publish the exact saved revision, submit a multi-line answer from mobile Chromium, prove PostgreSQL storage and download a version-bound JASP CSV.
- [ ] Verify the real API rejects length overflow and blank required values and leaves no invalid rows. Preserve existing conditional visibility, scalar field responses, role scoping and export defaults.
- [ ] Run focused and full required checks, independently review and record exact source, limits and isolated cleanup.
