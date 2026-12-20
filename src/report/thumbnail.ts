// src/report/thumbnail.ts

/** Wide enough for a triptych column on a laptop screen; the 1:1 view links
 * the original for anything finer (RFC-0007). */
export const THUMB_WIDTH = 400;
const THUMB_QUALITY = 60;
/** WebP's largest side. */
const WEBP_MAX = 16383;

/** A downscaled WebP preview for the report. WebP, not PNG: downscaled text
 * is all antialiased edges, which PNG barely compresses (a 400 px preview of a
 * full page came out at ~45% of the original's bytes; WebP ~8%). A long page
 * at a phone width (375 × 18,000) is never narrowed to 400 px and is taller
 * than WebP allows, so it is narrowed until its height fits: a narrower
 * preview, where it used to have none (ADR-0054). Display only: diffs are
 * always computed on the full-size captures (ADR-0003), and a thumbnail never
 * reaches the DB. */
export async function thumbnail(png: Uint8Array, maxWidth = THUMB_WIDTH): Promise<Uint8Array> {
  const { width, height } = await new Bun.Image(png).metadata();
  const fit = height > WEBP_MAX ? Math.max(1, Math.floor((width * WEBP_MAX) / height)) : maxWidth;
  return new Bun.Image(png)
    .resize(Math.min(maxWidth, fit), undefined, { withoutEnlargement: true })
    .webp({ quality: THUMB_QUALITY })
    .bytes();
}
