// src/report/report.ts
import type { Database } from "bun:sqlite";
import { dirname, join } from "node:path";
import { readComparisons, readRun, type ComparisonRow, type RunRow } from "../store/db";
import { rank, renderReport } from "./template";
import { failuresImages, prepareImages, type FullSizeImages, type ImageSource, type ReportImages } from "./images";
import { itemClass } from "./summary";
import { buildResults, type ImageFile } from "./results";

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

/** Write the `--json` results document for a run. `images` is what
 * writeReport returned: a linked PNG is named by its path from the working
 * directory; an embedded one has no file and is named by its hash alone. */
export async function writeResults(run: RunRow, rows: ComparisonRow[], jsonPath: string,
  reportPath: string, images: ImageSource): Promise<void> {
  const file: ImageFile = (r, side) => {
    const ref = images(r, side);
    const src = ref?.full ?? ref?.src;
    if (!src || src.startsWith("data:")) return undefined;
    return join(dirname(reportPath), decodeURIComponent(src));
  };
  await Bun.write(jsonPath, JSON.stringify(buildResults(run, rows, file), null, 2) + "\n");
}
