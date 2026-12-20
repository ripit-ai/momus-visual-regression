// src/report/report.ts
import type { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ParsedCli } from "../cli";
import type { ResolvedConfig } from "../config/schema";
import { readComparisons, readRun, type ComparisonRow, type RunRow } from "../store/db";
import { rank, renderReport } from "./template";
import { failuresImages, prepareImages, type FullSizeImages, type ImageSource, type ReportImages } from "./images";
import { itemClass } from "./summary";
import { buildResults, type ImageFile } from "./results";
import { renderSummary } from "./markdown";

/** Render one stored run. The gate comes from the run row, so an old run
 * re-renders with the verdict it had, whatever today's config says. Returns
 * where the images went, so `--json` can point at the same files. */
export async function writeReport(db: Database, runId: number, outPath: string, rows?: ComparisonRow[],
  images: ReportImages = "embed", fullSize: FullSizeImages = "all"): Promise<ImageSource> {
  const run = readRun(db, runId);
  if (!run) throw new Error(`run ${runId} not found`);
  // Accept pre-read rows so callers who already have them (e.g. for the exit
  // code) don't re-read every BLOB.
  rows ??= readComparisons(db, runId);
  const source = await prepareImages(rows, images, outPath, fullSize);
  await Bun.write(outPath, renderReport(rows, meta(run), gate(run), { images: source })); // overwrites (spec §6)
  return source;
}

const meta = (run: RunRow) =>
  ({ dev: run.devBaseUrl, prod: run.prodBaseUrl, runId: run.id, startedAt: run.startedAt, status: run.status });
const gate = (run: RunRow) => ({ allowAdded: run.allowAdded, allowRemoved: run.allowRemoved });

/** `--failures-report`: the comparisons that didn't pass, in one file with
 * every image inline, so a CI job can link it and a browser opens it as is.
 * Full-size images go to the worst comparisons first, up to a size budget
 * (ADR-0054). Independent of `output.reportImages`. */
export async function writeFailuresReport(run: RunRow, rows: ComparisonRow[], outPath: string): Promise<void> {
  const failures = rows.filter((r) => itemClass(r) !== "pass").sort((a, b) => rank(b) - rank(a));
  const images = await failuresImages(failures);
  await Bun.write(outPath, renderReport(rows, meta(run), gate(run), { images, failuresOnly: true }));
}

/** "a.html", "a.html and b.json", "a.html, b.json and c.html": what a command wrote. */
export function writtenFiles(files: (string | undefined)[]): string {
  const all = files.filter((f): f is string => Boolean(f));
  return all.length <= 1 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`;
}

/** Why the files a command is about to write can't all be written, or null: two
 * of them are the same file, and the later would silently replace the earlier.
 * A target that isn't a regular file, such as /dev/null, holds nothing to lose. */
export function outputClash(files: Record<string, string | undefined>): string | null {
  const seen = new Map<string, string>();
  for (const [name, file] of Object.entries(files)) {
    if (!file) continue;
    const path = resolve(file);
    const other = seen.get(path);
    if (other && (statSync(path, { throwIfNoEntry: false })?.isFile() ?? true)) {
      return `${other} and ${name} are the same file, ${file}. Give each its own.`;
    }
    seen.set(path, name);
  }
  return null;
}

/** Every file a command writes, by the name its user knows it by. */
export function commandOutputs(parsed: ParsedCli, config: ResolvedConfig): Record<string, string | undefined> {
  return {
    "output.db": config.output.db, "output.report (--out)": config.output.report, "--json": parsed.jsonPath,
    "--summary": parsed.summaryPath, "--failures-report": parsed.failuresReportPath,
  };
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
