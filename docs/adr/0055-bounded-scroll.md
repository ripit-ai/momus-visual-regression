# ADR-0055: The scroll stops after a page has grown 10,000 px, and when its time is up

**Date:** 2026-12-20 · **Status:** Accepted · **Extends:** [ADR-0032](0032-determinism-defaults-and-old-baselines.md), [ADR-0052](0052-settle-wait-leaves-room-for-the-scroll.md)

## Context

`autoScroll` scrolls each page to trigger lazy loading. On an infinite-scroll
page it never reaches the bottom, and its only bound was a number of 100 ms
steps. That left two ways for one page to hurt a whole run:

- **Memory.** With the default `timeoutMs`, a feed that loads at once reached
  106,500 px at 1280 px wide. Its PNG is small, but decoded it is about 545 MB,
  and a comparison holds dev, prod and the diff. Running out of memory ends the
  process, not the row ([ADR-0006](0006-errors-are-rows.md)).
- **Time.** A step takes longer than 100 ms on a busy page, so the scroll ran
  well past its budget, and on a page whose script never yields it never
  returned at all.

ADR-0052 makes this more common: pages whose network never goes idle are now
scrolled too, and feeds are often among them.

## Decision

**`stabilize.maxScrollGrowth`, default `10000`, `0` for no limit.** The scroll
stops once the page is that many px taller than when it began. The last batch
the page loaded can take it somewhat past the limit.

- **Growth, not height.** A long page that doesn't grow is still scrolled to
  the bottom, however tall it is, so its lazy images load.
- **Gated** ([ADR-0010](0010-baseline-compatibility-gate.md)), since it changes
  pixels. A baseline from before the setting had no limit, so `0` matches it.
  **The default matches it too,** which isn't strictly true of a page that grew
  past the limit. Reading it as "no limit" only would refuse every 1.x baseline
  on a default config, to protect the few that hold such a page, and
  [stability.md](../stability.md) promises that 1.x baselines stay diffable.
  Any other value is refused against such a baseline.

**The scroll's budget is kept by a timer in the page,** not by counting steps.
Not by `Date.now()` either, which `stabilize.clock` freezes.

**A page that doesn't answer for 10 s after its scroll budget is an error row.**
A script that never yields blocks the page's own timer, so this limit is kept
outside the page. It is generous because a busy page can hold its main thread
for seconds and still be worth capturing.

Rejected: cropping the screenshot to a maximum height. It would bound memory
for every page, but would silently stop comparing the bottom of long ones.

## Consequences

- A page that grows more than 10,000 px while it is scrolled is captured
  shorter than before, and fails against an older baseline until it is
  re-captured, or `maxScrollGrowth` is set to `0`.
- A page whose own content arrives during the scroll counts as growing. One
  that adds more than the limit that way isn't scrolled further, so lazy images
  near its end may be missing; a larger limit fixes that.
- It doesn't make a feed repeatable. How much loads before the limit still
  depends on response times, so dev and prod can differ in height. `remove` the
  feed, or capture an element with a scenario.
- A page that is very tall without growing can still use a lot of memory.
