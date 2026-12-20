# ADR-0052: The first load wait leaves time to scroll

**Date:** 2026-12-15 · **Status:** Accepted · **Extends:** [ADR-0032](0032-determinism-defaults-and-old-baselines.md)

## Context

A capture has one deadline, `stabilize.timeoutMs`, for everything up to the
steps: navigation, the wait for `waitUntil`, the scroll that triggers lazy
loading, the wait after it, fonts and images. The first wait was given all that
was left. A page whose network never goes idle (long polling, one request that
hangs) therefore spent the whole budget there, and the scroll and every wait
after it were skipped.

Such a capture has a hole for every lazy image beyond the browser's loading
distance, and nothing says so. The images were never requested, so
`unloadedImages` leaves them out on purpose
([ADR-0046](0046-unloaded-images-are-a-warning.md)), and `retries` doesn't
re-capture the baseline for them.

It was found as a false failure in three of five 19-page runs against one
production site, on a different page each time. With a request made to hang,
the same images went missing on the same pages; without one, they never did.

## Decision

**The first wait ends 5 s before the deadline, or halfway to it when less than
10 s is left** (`settleBudget`). The scroll always gets a share, and the total
is still bounded by `timeoutMs`.

**The network-idle wait after the scroll leaves 1 s for fonts and images** (or
half, when less than 2 s is left). On a page that never goes idle it too spends
all it is given, and those waits come after it. What they don't use goes back
to waiting for network idle, so content that arrives within `timeoutMs` is
still captured.

**If the first wait was cut short and the page has grown since the scroll, it is
scrolled once more.** The first scroll may have come before the page's own
content. A page that settled isn't scrolled again, since that could change a
capture that was already complete.

Considered and not done:

- **Splitting the budget in half.** A page that settles after the halfway point
  would be scrolled before its late content exists. Holding back a fixed 5 s
  keeps that window small with the default 15 s and smaller with more.
- **Setting `loading="eager"` on every image.** It needs no scroll for native
  lazy loading, but does nothing for IntersectionObserver loaders, and it also
  requests images the page never shows.
- **Reporting never-requested images as `pending`.** A carousel's clipped slides
  look the same, so it would warn about pages that are fine, and a warning
  doesn't put the image in the capture.

**It isn't in the baseline gate.** A page that settles is captured exactly as
before. For one that doesn't, the old capture was missing content that
`autoScroll` was always meant to load, so it isn't a behavior to stay
compatible with. The setup can't tell the gate which pages were affected
either: a hang comes and goes. Gating it would refuse every stored baseline to
protect the few with holes in them.

## Consequences

- A baseline frozen with such holes now fails against a complete dev capture
  until it is re-captured. Before, it failed whenever dev settled, so this
  makes an intermittent failure a steady one. `run` without a stored baseline
  is unaffected.
- A page that takes longer than `timeoutMs` less 5 s to settle is scrolled
  before it has. Content that arrives later is captured, but a lazy image in it
  may not be requested if too little time is left for the second scroll. A
  larger `timeoutMs` fixes that.
- An infinite-scroll page that never goes idle used to be captured at its
  initial height, and is now scrolled like any other. It grows by up to
  `stabilize.maxScrollGrowth` ([ADR-0055](0055-bounded-scroll.md)), so its
  baseline needs re-capturing.
- A page that never goes idle still takes close to `timeoutMs` per capture.
- If navigation alone uses up the budget, there is still no scroll.
