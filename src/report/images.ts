// src/report/images.ts
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { ComparisonRecord } from "../types";
import { itemClass } from "./summary";
import { thumbnail } from "./thumbnail";

/** How the report carries its images (RFC-0007): inline, as files beside it,
 * or inline previews with the files linked. */
export type ReportImages = "embed" | "link" | "thumbnails";
/** Which comparisons keep their full-size images; the rest get a preview
 * only (ADR-0054). A failure is any comparison that didn't pass. */
export type FullSizeImages = "all" | "failures";
export type ImageSide = "dev" | "prod" | "diff";
/** `full` is the original, linked, when `src` is only a preview. `preview`
 * marks a downscaled `src`: without `full`, there is no 1:1 view. */
export interface ImageRef { src: string; full?: string; preview?: true }
export type ImageSource = (r: ComparisonRecord, side: ImageSide) => ImageRef | undefined;

const SIDES: ImageSide[] = ["dev", "prod", "diff"];
const bytes = (r: ComparisonRecord, side: ImageSide) =>
  side === "dev" ? r.devImage : side === "prod" ? r.prodImage : r.diffImage;
const dataUri = (b: Uint8Array, type = "png") => `data:image/${type};base64,${Buffer.from(b).toString("base64")}`;

export const embedImages: ImageSource = (r, side) => {
  const b = bytes(r, side);
  return b ? { src: dataUri(b) } : undefined;
};

/** `reports/momus-report.html` → `reports/momus-report-images`. */
export function imagesDir(outPath: string): string {
  return join(dirname(outPath), basename(outPath, extname(outPath)) + "-images");
}

// Only names this module writes, so a re-render never deletes a user's file.
const OURS = /^\d{4,}-(dev|prod|diff)\.png$/;

async function previewUri(b: Uint8Array): Promise<string> {
  return dataUri(await thumbnail(b), "webp");
}

/** Write whatever files the mode needs and return where each image is. All
 * the report's file I/O lives here, so renderReport stays pure. */
export async function prepareImages(records: ComparisonRecord[], mode: ReportImages, outPath: string,
  fullSize: FullSizeImages = "all"): Promise<ImageSource> {
  if (mode === "embed" && fullSize === "all") return embedImages;
  const keepsFull = (r: ComparisonRecord) => fullSize === "all" || itemClass(r) !== "pass";
  let rel = "";
  let dir = "";
  if (mode !== "embed") {
    dir = imagesDir(outPath);
    mkdirSync(dir, { recursive: true });
    // A smaller run rendered into the same directory would otherwise leave the
    // previous render's images behind.
    for (const f of readdirSync(dir)) if (OURS.test(f)) rmSync(join(dir, f));
    rel = encodeURIComponent(basename(dir));
  }
  const refs = new Map<ComparisonRecord, Partial<Record<ImageSide, ImageRef>>>();
  for (const [i, r] of records.entries()) {
    const entry: Partial<Record<ImageSide, ImageRef>> = {};
    const full = keepsFull(r);
    // A row's three sides at once: previews encode on Bun.Image's worker thread.
    await Promise.all(SIDES.map(async (side) => {
      const b = bytes(r, side);
      if (!b) return;
      // The full-size image: inline in embed mode, otherwise a file beside the report.
      const original = async () => {
        if (mode === "embed") return dataUri(b);
        const file = `${String(i + 1).padStart(4, "0")}-${side}.png`;
        await Bun.write(join(dir, file), b);
        return `${rel}/${file}`;
      };
      if (full && mode !== "thumbnails") {
        entry[side] = { src: await original() };
        return;
      }
      // One image that won't decode must not cost the whole report (ADR-0006):
      // that side shows the original, as in link mode.
      let src: string;
      try {
        src = await previewUri(b);
      } catch {
        entry[side] = { src: await original() };
        return;
      }
      entry[side] = full ? { src, full: await original(), preview: true } : { src, preview: true };
    }));
    refs.set(r, entry);
  }
  return (r, side) => refs.get(r)?.[side];
}

/** How much image the failures report holds at full size: base64 bytes in the
 * page. Today's 12 failures on a 19-page site take 43 MB; a change that breaks
 * every page would take several times that (ADR-0054). */
export const FAILURES_FULL_SIZE_BUDGET = 100_000_000;

/** Lossless, so the 1:1 view shows the capture's own pixels; WebP is a third
 * smaller than PNG on screenshots. A side too large for WebP (16,383 px) stays
 * PNG. */
async function losslessUri(b: Uint8Array): Promise<string> {
  try {
    return dataUri(await new Bun.Image(b).webp({ lossless: true }).bytes(), "webp");
  } catch {
    return dataUri(b);
  }
}

/** The failures report's images, all inline: one file to open from a link.
 * `records` come worst first, and each gets its full-size images while they
 * fit in `budget`; from the first that doesn't, every row gets previews. So
 * the comparisons most worth a 1:1 look have it, and a run where every page
 * changed still makes a page a browser can open (ADR-0054). */
export async function failuresImages(records: ComparisonRecord[],
  budget = FAILURES_FULL_SIZE_BUDGET): Promise<ImageSource> {
  const refs = new Map<ComparisonRecord, Partial<Record<ImageSide, ImageRef>>>();
  let used = 0;
  let fits = true;
  for (const r of records) {
    const sides = SIDES.filter((side) => bytes(r, side));
    if (fits) {
      const srcs = await Promise.all(sides.map((side) => losslessUri(bytes(r, side)!)));
      const size = srcs.reduce((n, s) => n + s.length, 0);
      if (used + size <= budget) {
        used += size;
        refs.set(r, Object.fromEntries(sides.map((side, i) => [side, { src: srcs[i]! }])));
        continue;
      }
      fits = false;
    }
    const entry: Partial<Record<ImageSide, ImageRef>> = {};
    await Promise.all(sides.map(async (side) => {
      const b = bytes(r, side)!;
      // A preview that won't decode: the original, as prepareImages does.
      try {
        entry[side] = { src: await previewUri(b), preview: true };
      } catch {
        entry[side] = { src: dataUri(b) };
      }
    }));
    refs.set(r, entry);
  }
  return (r, side) => refs.get(r)?.[side];
}
