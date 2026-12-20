// src/report/template.ts
import type { ComparisonRecord, Region } from "../types";
import { summarize, itemClass, dimensionNote, unloadedNotes } from "./summary";
import { STRICT_GATE, type GateOptions } from "../pipeline/verdict";
import { embedImages, type ImageRef, type ImageSide, type ImageSource } from "./images";
import { STYLES } from "./styles";
import { CLIENT_SCRIPT } from "./client";

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
}

function name(r: ComparisonRecord): string {
  return esc(r.label ?? r.path);
}

/** Source-level error rows carry viewport 0: they belong to no width. */
function vp(r: ComparisonRecord): string {
  return r.viewport > 0 ? ` <span class="vp">@${r.viewport}</span>` : "";
}

const pct = (n: number, of: number) => `${((n / of) * 100).toFixed(3)}%`;

/** Outlines over an image, as percentages of that image's own size, so they
 * track it however the page scales it. Every image shares one frame (padding
 * is only right and bottom), so one region list serves all three. No size, no
 * outlines: a pre-v5 row knows only the diff's. */
function boxes(regions: Region[] | undefined, w: number | undefined, h: number | undefined, cls: string): string {
  if (!regions?.length || !w || !h) return "";
  return regions.map((g) =>
    `<div class="${cls}" style="left:${pct(g.x, w)};top:${pct(g.y, h)};width:${pct(g.width, w)};height:${pct(g.height, h)}"></div>`).join("");
}

/** `width`/`height` are the capture's own size, so 1:1 is exact even while a
 * thumbnail is showing. `--fw` is a narrower side's share of the padded width,
 * so dev and prod stay registered when the overlay modes stack them. */
function figure(images: ImageSource, r: ComparisonRecord, side: ImageSide, w?: number, h?: number, single = false): string {
  const ref = images(r, side);
  // In a viewer, 1:1 swaps the original in; a lone image has no viewer, so it links it.
  const full = ref?.full && !single ? ` data-full="${esc(ref.full)}"` : "";
  const size = w && h ? ` width="${w}" height="${h}"` : "";
  const fw = r.width && w && w !== r.width ? ` style="--fw:${(w / r.width).toFixed(4)}"` : "";
  const img = `<img src="${esc(ref?.src ?? "")}"${full} alt="${side}"${size} loading="lazy" decoding="async">`;
  // The caption links the live page; a removed or source-error row has no URL to link.
  const url = side === "dev" ? r.devUrl : side === "prod" ? r.prodUrl : "";
  const caption = url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${side}</a>` : side;
  return `<figure data-side="${side}"><figcaption>${caption}</figcaption><div class="frame"${fw}>` +
    (single ? linkFull(img, ref) : img) +
    `${boxes(r.regions, w, h, "box")}${boxes(r.unstableRegions, w, h, "box unstable")}</div></figure>`;
}

/** Thumbnails mode: the preview opens the original. */
function linkFull(img: string, ref: ImageRef | undefined): string {
  return ref?.full ? `<a href="${esc(ref.full)}" target="_blank" rel="noopener">${img}</a>` : img;
}

const NO_FULL_SIZE = "This report has only previews of this comparison";

const SIDES = ["dev", "prod", "diff"] as const;

/** Whether the row's images were left out to keep the file small (ADR-0054). */
function isOmitted(r: ComparisonRecord, images: ImageSource): boolean {
  return SIDES.some((side) => images(r, side)?.omitted);
}

const OMITTED_NOTE = `<div class="note">This comparison's images were left out to keep this file small enough to open. ` +
  "The full report has them.</div>";

/** Whether every side this row shows has a full-size image to zoom to. */
function hasFullSize(r: ComparisonRecord, images: ImageSource): boolean {
  return SIDES.every((side) => {
    const ref = images(r, side);
    return !ref?.preview || Boolean(ref.full);
  });
}

const MODES = [["side", "Side by side"], ["slider", "Slider"], ["onion", "Onion skin"], ["highlight", "Highlight"]] as const;

/** The mode toolbar is per item, but the mode itself is global: the client
 * script keeps every toolbar in step with <main data-mode>. */
function viewer(r: ComparisonRecord, figures: string, zoomable: boolean): string {
  const modes = MODES.map(([m, label]) =>
    `<button type="button" data-mode="${m}" aria-pressed="${m === "side"}">${label}</button>`).join("");
  // A preview with no original behind it would only be blown up, not shown 1:1.
  const zoom = zoomable ? "" : ` disabled title="${NO_FULL_SIZE}"`;
  const sw = r.width ? ` style="--sw:${r.width}px"` : "";
  return `<div class="viewer" style="--mix:50">
    <div class="modes" role="toolbar" aria-label="Comparison mode">${modes}` +
    `<span class="mix-l">dev</span><input type="range" class="mix" min="0" max="100" value="50" aria-label="dev to prod"><span class="mix-r">prod</span>` +
    `<button type="button" data-action="zoom" aria-pressed="false"${zoom}>1:1</button></div>
    <div class="stage"><div class="triptych"${sw}>${figures}</div></div>
  </div>`;
}

/** What the client script filters, groups and ranks by. */
function opening(r: ComparisonRecord): string {
  const cls = itemClass(r);
  return `<details class="item ${cls}" data-status="${cls}" data-source="${esc(r.source ?? "pages")}" ` +
    `data-viewport="${r.viewport}" data-target="${esc(r.targetId ?? r.path)}" data-label="${name(r)}" data-rank="${rank(r)}">`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Which images a side was captured without, and what to do about it. On
 * every kind of row: a missing image explains a failure, and on a pass it is
 * still something the reviewer was not shown (ADR-0046). */
function unloadedWarning(r: ComparisonRecord): string {
  const lines = unloadedNotes(r);
  if (lines.length === 0) return "";
  const advice = r.status === "added" || r.status === "removed"
    ? ""
    : " A difference here may be a missing image, not a change." +
      (r.prodUnloadedImages?.length ? " prod is the frozen baseline: re-capture it with momus snapshot." : "");
  return `\n  <div class="note warn">${lines.map(esc).join(" ")}${advice}</div>`;
}

/** One comparison as a collapsed accordion. */
function item(r: ComparisonRecord, images: ImageSource): string {
  const omitted = isOmitted(r, images);
  if (r.status === "error") {
    // A one-sided failure still shows the side that rendered (RFC-0006).
    const sides = [
      r.devImage ? figure(images, r, "dev", r.devWidth, r.devHeight, true) : "",
      r.prodImage ? figure(images, r, "prod", r.prodWidth, r.prodHeight, true) : "",
    ].join("");
    return `${opening(r)}
  <summary><span class="badge err">ERROR</span> <span class="path">${name(r)}</span>${vp(r)}</summary>
  <div class="msg">${esc(r.error ?? "unknown error")}</div>${unloadedWarning(r)}${omitted ? `\n  ${OMITTED_NOTE}` : sides ? `\n  <div class="single">${sides}</div>` : ""}
</details>`;
  }
  if (r.status === "added" || r.status === "removed") {
    // Only one side exists, so there is nothing to diff: show that side alone.
    const [badge, caption, img] = r.status === "added"
      ? [`<span class="badge new">ADDED</span>`, "dev (not in the baseline)", images(r, "dev")]
      : [`<span class="badge gone">REMOVED</span>`, "baseline (no longer listed)", images(r, "prod")];
    const body = img
      ? `<figure><figcaption>${caption}</figcaption>${linkFull(`<img src="${esc(img.src)}" alt="${r.status}">`, img)}</figure>`
      : `<div class="msg">${esc(r.error ?? "no image captured")}</div>`;
    return `${opening(r)}
  <summary>${badge} <span class="path">${name(r)}</span>${vp(r)}</summary>${unloadedWarning(r)}
  ${omitted ? OMITTED_NOTE : `<div class="single">${body}</div>`}
</details>`;
  }
  const badge = r.status === "unstable" ? `<span class="badge unstable">UNSTABLE</span>`
    : r.passed ? `<span class="badge pass">PASS</span>` : `<span class="badge fail">FAIL</span>`;
  const score = ((r.diffScore ?? 0) * 100).toFixed(2);
  const regions = r.regionCount ? ` <span class="regions">${plural(r.regionCount, "region", "regions")}</span>` : "";
  const retries = r.retries ? ` <span class="retries">${plural(r.retries, "retry", "retries")}</span>` : "";
  const missing = (r.devUnloadedImages?.length ?? 0) + (r.prodUnloadedImages?.length ?? 0);
  const unloaded = missing ? ` <span class="unloaded">${plural(missing, "image", "images")} not loaded</span>` : "";
  const dims = dimensionNote(r);
  const notes = [
    dims ? `${esc(dims)}. The magenta band is where only one side has pixels.` : "",
    r.status === "unstable"
      ? "prod rendered differently across two baseline captures (dashed outlines), so this diff doesn't count. " +
        "Mask what moves with stabilize.mask, then re-capture the baseline."
      : "",
  ].filter(Boolean).map((n) => `\n  <div class="note">${n}</div>`).join("");
  return `${opening(r)}
  <summary>${badge} <span class="path">${name(r)}</span>${vp(r)}${regions}${retries}${unloaded} <span class="score">${score}%</span></summary>${unloadedWarning(r)}${notes}
  ${omitted ? OMITTED_NOTE : viewer(r, figure(images, r, "dev", r.devWidth, r.devHeight) +
    figure(images, r, "prod", r.prodWidth, r.prodHeight) + figure(images, r, "diff", r.width, r.height),
    hasFullSize(r, images))}
</details>`;
}

/** Worst-first ordering: errors, then added/removed/unstable (unreviewed
 * changes, above any diff score, which is at most 1), then highest diffScore.
 * The failures report hands out full-size images in this order too. */
export function rank(r: ComparisonRecord): number {
  if (r.status === "error") return Infinity;
  if (r.status === "added" || r.status === "removed" || r.status === "unstable") return 2;
  return r.diffScore ?? 0;
}

/** Triage order: what most needs a look first. */
const STATUSES = [["fail", "Failed"], ["error", "Errored"], ["added", "Added"], ["removed", "Removed"],
  ["unstable", "Unstable"], ["pass", "Passed"]] as const;

/** A select only when there is something to choose between. */
function select(key: string, all: string, values: string[]): string {
  if (values.length < 2) return "";
  return `<select data-filter="${key}"><option value="">${all}</option>` +
    values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join("") + "</select>";
}

function filters(records: ComparisonRecord[], viewports: number[]): string {
  const counts = new Map<string, number>();
  for (const r of records) counts.set(itemClass(r), (counts.get(itemClass(r)) ?? 0) + 1);
  const chips = STATUSES.filter(([st]) => counts.has(st)).map(([st, label]) =>
    `<button type="button" data-status="${st}" aria-pressed="true">${label} <span class="n">${counts.get(st)}</span></button>`).join("");
  const sources = [...new Set(records.map((r) => r.source ?? "pages"))].sort();
  return `<nav class="filters" aria-label="Filters">
    <span class="statuses">${chips}</span>
    ${select("source", "All sources", sources)}${select("viewport", "All viewports", viewports.map(String))}
    <input type="search" data-filter="path" placeholder="Filter by name ( / )" aria-label="Filter by name">
    <button type="button" data-action="group" aria-pressed="false">Group by target</button>
    <span class="shown"></span>
  </nav>
  <div class="keys">j / k next / previous · 1–4 or m mode · z 1:1 · g group · / search</div>`;
}

/** Only shown when present, so a pages-only report reads exactly as before. */
function changes(s: { added: number; removed: number; unstable: number; unloaded: number }): string {
  return (s.added ? ` · ${s.added} added` : "") + (s.removed ? ` · ${s.removed} removed` : "") +
    (s.unstable ? ` · ${s.unstable} unstable` : "") +
    (s.unloaded ? ` · ${s.unloaded} with images not loaded` : "");
}

/** The failures report's own header line: what it leaves out, and which
 * comparisons ran out of room for full-size images. */
function scope(records: ComparisonRecord[], shown: ComparisonRecord[], images: ImageSource): string {
  const passed = records.length - shown.length;
  const lines = [passed
    ? `Comparisons that didn't pass. The ${plural(passed, "comparison", "comparisons")} that passed ${passed === 1 ? "is" : "are"} in the full report.`
    : "Comparisons that didn't pass. None passed."];
  const omitted = shown.filter((r) => isOmitted(r, images)).length;
  const previews = shown.filter((r) => !hasFullSize(r, images)).length;
  if (previews) {
    lines.push(`${plural(previews, "comparison has", "comparisons have")} previews only, to keep this file small enough to open: ` +
      "the full report has their full-size images.");
  }
  if (omitted) {
    lines.push(`${plural(omitted, "comparison is", "comparisons are")} listed without images, for the same reason: ` +
      "the full report has them.");
  }
  return lines.map((l) => `<div class="scope">${l}</div>`).join("\n  ");
}

/** `failuresOnly` renders the comparisons that didn't pass, under a header
 * that still counts the whole run (ADR-0054). */
export function renderReport(
  records: ComparisonRecord[],
  meta: { dev: string; prod: string; runId?: number; startedAt?: string; status?: string },
  gate: GateOptions = STRICT_GATE,
  opts: { images?: ImageSource; failuresOnly?: boolean } = {},
): string {
  const images = opts.images ?? embedImages;
  const shown = opts.failuresOnly ? records.filter((r) => itemClass(r) !== "pass") : records;
  const sorted = [...shown].sort((a, b) => rank(b) - rank(a));
  const s = summarize(records, gate);
  // A run that never completed (failed before comparing, or killed) has rows
  // that are missing or partial; "all passed" would be a lie. No status means
  // an in-memory render of rows the caller just produced.
  const incomplete = meta.status !== undefined && meta.status !== "complete";
  if (incomplete) s.verdict = "FAIL";
  const statusLabel = meta.status === "running" ? "incomplete" : meta.status;
  // An unfinished run has nothing failing to show, but it didn't pass either.
  const empty = incomplete ? "No comparison failed, but the run didn't complete." : "Every comparison passed.";
  const items = opts.failuresOnly && sorted.length === 0 && records.length > 0
    ? `<p class="empty">${empty}</p>`
    : sorted.map((r) => item(r, images)).join("\n");
  const worst = s.worst
    ? `worst: ${esc(s.worst.path)} @${s.worst.viewport} (${s.worst.pct}%)`
    : "worst: n/a";

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>momus report</title>
<style>${STYLES}</style></head><body>
<header class="${s.verdict}">
  <div class="verdict">momus — ${s.verdict}</div>
  <div class="urls">${esc(meta.dev)} vs ${esc(meta.prod)}</div>
  ${meta.runId !== undefined ? `<div class="run">run #${meta.runId}${meta.startedAt ? ` · ${esc(meta.startedAt)}` : ""}${incomplete ? ` · ${esc(statusLabel ?? "")}` : ""}</div>` : ""}
  <div class="counts">${s.total} comparisons · ${s.passed} passed · ${s.failed} failed · ${s.errored} errored${changes(s)}</div>
  <div class="extras">${worst} · viewports: ${s.viewports.join(", ")}</div>
  ${opts.failuresOnly ? scope(records, shown, images) : ""}
  ${filters(shown, s.viewports)}
</header>
<main data-mode="side">${items}</main>
<script>${CLIENT_SCRIPT}</script>
</body></html>`;
}
