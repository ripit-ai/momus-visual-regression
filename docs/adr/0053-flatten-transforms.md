# ADR-0053: `stabilize.flattenTransforms` draws flat 3D transforms in 2D

**Date:** 2026-12-16 · **Status:** Accepted · **Extends:** [ADR-0032](0032-determinism-defaults-and-old-baselines.md)

## Context

`transform: translateZ(0)` and `translate3d(0,0,0)` move nothing. Sites use them
to have Chromium draw an element as its own compositing layer, often by way of
a ripple or hover effect on every button. When such a layer sits at a fraction
of a pixel (a centred button usually does), Chromium sometimes draws its text
about half a pixel to the side. Which one it draws depends on how busy it is.
The layout is the same either way.

It was found as a false failure on one page of one production site: the labels
of two buttons, 311 pixels, in two of five 19-page runs. In those five runs
prod had the shifted text in three and dev in three, and the page failed when
the two disagreed. Slowing the browser's CPU 6× (CDP
`Emulation.setCPUThrottlingRate`) reproduces it in nearly every capture, with
the same pixels.

At a `failScore` of 0 that fails the page. At the default 1% it doesn't, but the
noise is still in every diff image.

## Decision

`stabilize.flattenTransforms: boolean`, default `false`. After the settle, every
element whose transform is written in 3D but computes to a flat matrix gets that
2D matrix as an inline `!important` style.

- **The value is the browser's own.** `getComputedStyle` returns `matrix(…)` for
  a flat transform and `matrix3d(…)` for a really 3D one, which is left alone.
  The element doesn't move, and it stays a stacking context and a containing
  block, which `transform: none` would undo.
- **Only transforms written in 3D.** The computed style can't tell
  `translateZ(0)` from `translateX(0)`; the CSS Typed OM can (`is2D`). Elements
  that never had the problem aren't touched.
- **The element's `transition` is switched off with it.** Otherwise a button with
  a hover transition animates from the old transform to the new one, and still
  has its layer when the screenshot is taken. `disableAnimations` doesn't
  prevent that inside shadow roots, where its stylesheet doesn't apply.
- **Off by default, and gated**
  ([ADR-0010](0010-baseline-compatibility-gate.md)). Text that loses its layer is
  antialiased with the page's, so a few edge pixels change on any page with such
  a button (1 to 124 in a 19-page check). On by default it would refuse every
  stored baseline. A baseline from before this setting reads as `false`, which
  is how it was captured, so it stays diffable while the setting is off.

Considered and not done:

- **`retries`.** It re-captures dev only, and half the time prod is the odd one.
- **Capturing again until two screenshots match.** Under load, three in a row
  can all be shifted. A throwaway first screenshot and a forced repaint don't
  help either.
- **Chromium flags.** Six compositor and raster flags made no reliable
  difference. `--enable-low-end-device-mode` did, but changes far more than this.
- **Asking sites to drop the transform.** It would change production to suit a
  test tool.

## Consequences

- Turning it on or off forces a re-capture of the baseline, like any other
  stabilize change.
- It works in Chromium, which is where the problem was seen. Firefox has no CSS
  Typed OM, so the setting does nothing there. It isn't an error, since
  `--browser` can run one config in any engine.
- Not reached: pseudo-elements, iframes, closed shadow roots, and layers made
  another way (`will-change: transform`, `backface-visibility: hidden`).
- Also not reached: an element whose finished animation still holds its
  transform (`animation-fill-mode: forwards` or `both`, as in the usual "fade in
  up" effect). The animation outranks the inline style, and Chromium keeps the
  layer for it. Cancelling it would also drop whatever else it holds, such as
  the opacity that makes the element visible.
- With `disableAnimations` off, a transform caught mid-animation is fixed at its
  value at that moment, just before the screenshot.
