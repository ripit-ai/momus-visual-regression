# ADR-0051: `--summary FILE` writes Markdown rendered from the results document, for people

**Date:** 2026-12-04 · **Status:** Accepted · **Implements:** [RFC-0008](../rfcs/0008-cli-ci-integration.md) (the Markdown summary)

## Context

[RFC-0008](../rfcs/0008-cli-ci-integration.md) proposed `--summary FILE`: a
Markdown summary of a run, suitable for GitHub's `$GITHUB_STEP_SUMMARY` or a
pull request comment. Until now a CI run showed its outcome only as an exit
code and one stdout line; the HTML report had to be downloaded as an
artifact to see which pages failed.

GitHub's job summaries render Markdown with two limits that shape the design:
they don't display `data:` images, and a step's summary over 1 MiB is
rejected. A pull request comment is limited further, to 65,536 characters.

## Decision

`momus run` and `momus report` take `--summary FILE`, which writes the
summary beside the HTML report, with or without `--json`.

- **Rendered from the `--json` document.** `renderSummary` in
  `src/report/markdown.ts` is a pure function of the results document
  ([ADR-0043](0043-json-results-document.md)). Verdict, outcomes and gate
  decisions come from one place, so the summary can't disagree with the
  document or the exit code. The document is built once when both flags are
  given. With `--summary` alone it is still built, hashing every image, a cost
  ADR-0043 already accepted for `--json`.
- **Contents:** the verdict; the dev and prod base URLs; the counts (passed,
  failed, errored, unstable, added, removed) and how many comparisons had
  images that didn't load; a table of every comparison that fails the run;
  and the momus version and the baseline's capture time.
- **The table is "fails the gate", not "failed or errored".** Added and
  removed targets the gate doesn't allow also make the run FAIL, and a
  summary that says FAIL over an empty table would send people to the report
  for no reason. Rows are ordered by score, highest first, with rows that have
  none (errors, added, removed) after them in the document's order. Each row
  links the page on dev and prod.
- **No images.** GitHub won't show embedded ones, and hosting them is the 2.0
  server's job ([RFC-0010](../rfcs/0010-server.md)). The footer names the
  HTML report, where they are.
- **Bounded size.** At most 50 rows, then a line with the count of the rest.
  Labels and error messages are cut to one line of 200 characters, and a URL
  over 2,048 characters isn't linked. The table also stops before the file
  passes 60,000 bytes, so it fits in a comment however long the URLs are.
- **Escaped, not trusted.** Labels, messages and URLs come from the site and
  the config. Text is backslash-escaped so it can't open a link, emphasis,
  HTML or a new table cell; URLs are linked only when they are http(s), with
  the characters that could end the link or the cell percent-encoded. GitHub
  also links a plain `@name`, `#12` or URL, and a mention in a comment notifies
  someone. Escapes don't prevent that, so a zero-width space breaks them up;
  text copied from the summary carries it.
- **No credentials.** `user:password@` is removed from every http(s) URL,
  including those inside error messages, because the file is made to be posted.
- **Overwrites `FILE`,** like the report and `--json`. Appending to
  `$GITHUB_STEP_SUMMARY` is the workflow's step, which also lets a containerized
  run write into the workspace ([ci.md](../ci.md)).
- **Not written on exit `2`,** like the report and `--json`: there are no
  results to summarize.
- **For people, not a contract.** The Markdown's wording and layout may change
  in any release ([stability.md](../stability.md)); scripts read `--json`.

Rejected: rendering from the comparison rows directly, which would avoid
hashing images when only `--summary` is given. It would mean a second copy of
the verdict and outcome rules beside `buildResults`, and losing the option of
rendering a summary from a saved document later.

## Consequences

- A CI job can show a run's outcome on its summary page with one flag and one
  `cat`, without downloading the report.
- The summary never shows what changed on a page, only that it did and by how
  much. Seeing it still means opening the report.
- `--junit`, CI-variable detection, the GitHub Action and sharding remain
  proposals in RFC-0008.
