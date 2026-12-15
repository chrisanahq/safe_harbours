# Publishing careers from FileDrop

Schema sign-off: 2026-12-14, owner, “FileDrop — approve the redesign, read-only website feed and one job postings table with history”

Decisions on 2026-12-14

- “Show all locations but keep Hamilton as the required commute destination”
- “Recheck the opening and explain if it closed, with a link to other jobs”

The approved walkthrough

```mermaid
flowchart LR
  HR[HR in FileDrop] -->|Draft, publish or close| Versions[Posting history by agency]
  Versions -->|Only published open ads for the connected agency| Site[Website server]
  Site -->|Job details| Visitor[Applicant]
  Visitor -->|Form and résumé| Site
  Site -->|Check again then send privately| Inbox[Job Applicants and HR email]
```

## Website

Keep the existing editor until the feed is enabled. Use the same authoritative source for the list, job page, search metadata and final availability check. Reuse the job section, pay and employment formatters, spam check and résumé sender. Distinguish outages from an empty board. No website schema changes.

[Front on Mobbin](https://mobbin.com/sites/sections/68dd4cc4-1798-49db-917b-efde6fcb1a00) informed the compact openings list. [Workable](https://mobbin.com/screens/fb62f950-3081-492c-b85e-415a4b22b9bb) and [Deputy](https://mobbin.com/screens/cf9f4bdb-bce8-4258-b5a6-0abc63084adf) informed the separate job page and grouped form. [Google’s guidance](https://developers.google.com/search/docs/appearance/structured-data/job-posting) informs the location list and removal of closed listings. [Ashby](https://developers.ashbyhq.com/docs/public-job-posting-api) illustrates a published jobs feed.

See the [website guide](../../web/README.md#publishing-jobs-from-filedrop) for the switch and rollback.
