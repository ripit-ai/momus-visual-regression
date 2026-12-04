// src/report/report.ts
import type { Database } from "bun:sqlite";
import { dirname, join } from "node:path";
import { readComparisons, readRun, type ComparisonRow, type RunRow } from "../store/db";
import { renderReport } from "./template";
import { prepareImages, type ImageSource, type ReportImages } from "./images";
import { buildResults, type ImageFile } from "./results";
import { renderSummary } from "./markdown";

/** Render one stored run. The gate comes from the run row, so an old run
 * re-renders with the verdict it had, whatever today's config says. Returns
 * where the images went, so `--json` can point at the same files. */
export async function writeReport(db: Database, runId: number, outPath: string, rows?: ComparisonRow[],
  images: ReportImages = "embed"): Promise<ImageSource> {
  const run = readRun(db, runId);
  if (!run) throw new Error(`run ${runId} not found`);
  // Accept pre-read rows so callers who already have them (e.g. for the exit
  // code) don't re-read every BLOB.
  rows ??= readComparisons(db, runId);
  const source = await prepareImages(rows, images, outPath);
  const html = renderReport(
    rows,
    { dev: run.devBaseUrl, prod: run.prodBaseUrl, runId: run.id, startedAt: run.startedAt, status: run.status },
    { allowAdded: run.allowAdded, allowRemoved: run.allowRemoved },
    { images: source },
  );
  await Bun.write(outPath, html); // overwrites (spec §6)
  return source;
}

/** Where `--json` and `--summary` go; either may be absent. */
export interface ResultFiles {
  json?: string;
  summary?: string;
}

/** Write the `--json` results document and the `--summary` Markdown for a
 * run, whichever were asked for. The summary is rendered from the document,
 * built once for both. `images` is what writeReport returned: a linked PNG
 * is named by its path from the working directory; an embedded one has no
 * file and is named by its hash alone. */
export async function writeResults(run: RunRow, rows: ComparisonRow[], files: ResultFiles,
  reportPath: string, images: ImageSource): Promise<void> {
  if (!files.json && !files.summary) return;
  const file: ImageFile = (r, side) => {
    const ref = images(r, side);
    const src = ref?.full ?? ref?.src;
    if (!src || src.startsWith("data:")) return undefined;
    return join(dirname(reportPath), decodeURIComponent(src));
  };
  const results = buildResults(run, rows, file);
  if (files.json) await Bun.write(files.json, JSON.stringify(results, null, 2) + "\n");
  if (files.summary) await Bun.write(files.summary, renderSummary(results, { report: reportPath }));
}

/** "a.html", "a.html and b.json", "a.html, b.json and c.md": what a command wrote. */
export function writtenFiles(report: string, files: ResultFiles): string {
  const all = [report, files.json, files.summary].filter((f): f is string => Boolean(f));
  return all.length === 1 ? all[0]! : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`;
}
