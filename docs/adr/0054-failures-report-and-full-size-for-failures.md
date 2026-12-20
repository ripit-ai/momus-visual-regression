# ADR-0054: A one-file failures report, and full-size images for failures only

**Date:** 2026-12-17 · **Status:** Accepted

## Context

In CI the report is read from a build artifact. A `thumbnails` report and its
`-images` directory download as one zip, which the reviewer unzips before
seeing anything. GitHub can serve a single uploaded file as a page
(`actions/upload-artifact` with `archive: false`), but only one file: a
`thumbnails` report opened that way has no originals, so its 1:1 view fails.

On a 19-page production site at two widths (38 comparisons, 12 failing on
content), the run's images were 173 MB. 118 MB of that was the 26 comparisons
that passed: with `failScore: 0` their dev and prod captures are identical, so
the full-size pair says nothing the preview doesn't.

The same run showed that previews of long pages at a phone width were missing.
WebP stops at 16,383 px a side, and a 375 px capture is never scaled down, so a
375 × 18,114 page had no WebP preview; `prepareImages` fell back to the linked
original, which a report opened on its own doesn't have. Six of the 38
comparisons showed no images that way, one of them a failure.

## Decision

**`--failures-report FILE`** on `run` and `report` writes a second report: the
comparisons that didn't pass (failed, errored, added, removed and unstable), in
one HTML file with every image inline, whatever `output.reportImages` says.

- **Full size, lossless.** A failure is often a few hundred pixels, and the
  reviewer zooms to 1:1 to see them, so images are lossless WebP, a third
  smaller than PNG on screenshots. A side WebP can't hold stays PNG.
- **A size budget, worst first.** Images are added in the report's own order
  (`rank`), at most 100 MB of base64 in all. Full-size images take up to 75 MB;
  from the first comparison that doesn't fit, every comparison gets a preview
  and no 1:1 view, until the 100 MB are used; the rest are listed without
  images. The worst comparisons, the ones most worth a close look, keep their
  originals, and a run where every page changed still makes a file a browser
  opens. The header says how many have previews only, and how many no images.
  Previews have to count: at a phone width, three can take over 1 MB, so a
  site-wide change would add hundreds of MB of them.
- **The header counts the whole run.** Verdict, totals and worst comparison
  are the run's, as in the full report, with a line saying how many passed and
  aren't shown, so the page can't be read as the whole run. With nothing to
  show, it says every comparison passed.

**Two outputs at one path are refused** with exit `2`, before anything is
captured. `--failures-report momus-report.html` would otherwise replace the
full report it points its reader to. The check covers every file a command
writes, `output.db` included, since overwriting that loses the baseline. A
target that isn't a regular file, such as `/dev/null`, is allowed.

**`output.fullSizeImages: "all" | "failures"`**, default `"all"`. With
`"failures"`, comparisons that passed get a preview only: inline in `embed`,
and no file in `link` or `thumbnails`. Their 1:1 button is disabled, since a
preview blown up to the capture's size would look like a rendering problem.
The default keeps every existing report as it was.

**A preview too tall for WebP is narrowed until it fits.** A preview is for
display, scaled to the column anyway, and 1:1 uses the original. On the run
above, the six long pages' 18 previews take 5.3 MB this way; full-height JPEG
previews took 12.7 MB.

## Consequences

- CI can link the failures and still upload the full report for the passes;
  with `fullSizeImages: "failures"` the full report's zip loses the duplicate
  originals (164 MB → 63 MB on the site above, its report page 12 MB → 19 MB
  now that the long pages have previews).
- The failures report on that run is 43 MB and opened in about 4 s at a
  simulated 100 Mbit/s in Chromium; Firefox and WebKit opened it locally with
  every image at full size.
- Lossless WebP is slow to encode: about 1.7 s for a 1280 × 8,000 capture,
  about 18 s for those 12 comparisons on a 4-core machine. The budget caps it,
  since full-size encoding stops at the first comparison that doesn't fit, and
  previews at the first that passes the total.
- `renderReport` stays pure: the failures report is `failuresOnly` plus an
  `ImageSource`, and `ImageRef.preview` tells it which rows can't zoom.
- `--json` is unchanged: a passing image that was never written has
  `file: null`, as an embedded one always had.

## Alternatives rejected

- **Lossy WebP at quality 90** made the page 28 MB, but compression artefacts
  can hide or invent the few pixels a small failure is about.
- **PNG** needs no encoding but made the page 74 MB, and it took 7 s instead
  of 4 s to open at 100 Mbit/s.
- **A failures filter in the full report** (a URL parameter) still downloads
  every image, and a single-file full report is the 173 MB that started this.
- **Crops around the changed regions** would be smaller still, but lose the
  page around a change and the slider and onion-skin views.
- **A flag or config field for the budget.** Nobody has needed another value
  yet; a constant is easy to make configurable later, and a setting is hard to
  take away.
