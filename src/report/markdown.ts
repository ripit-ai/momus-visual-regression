// src/report/markdown.ts
import type { Results } from "./results";

/** Rows in the table; the rest are counted in a line under it. GitHub caps a
 * step summary at 1 MiB, and a reader stops well before 50 rows anyway. */
export const SUMMARY_MAX_ROWS = 50;
// With these, a row is at most a few KiB, so 50 rows stay far below 1 MiB
// whatever the input: labels and errors are trimmed, and a URL too long to
// be a page isn't linked.
const MAX_TEXT = 200;
const MAX_URL = 2048;

type Comparison = Results["comparisons"][number];

/** Markdown-escape `s` for a table cell: one line, no character that could
 * start a link, emphasis, HTML or a new cell. */
function text(s: string, max = MAX_TEXT): string {
  const line = s.replace(/\s+/g, " ").trim();
  const cut = line.length > max ? `${line.slice(0, max - 1)}…` : line;
  return cut.replace(/[\\`*_~[\]<>|&]/g, (c) => `\\${c}`);
}

/** A link to `url`, or nothing for one that isn't a plain http(s) URL. The
 * angle-bracket destination allows parentheses; the few characters it can't
 * hold, and `|`, which would split the table cell, are percent-encoded. */
function link(label: string, url: string): string | null {
  if (!/^https?:\/\//i.test(url) || url.length > MAX_URL) return null;
  const safe = url.replace(/[<>|\\\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
  return `[${label}](<${safe}>)`;
}

const pct = (score: number | null) => (score === null ? "" : `${(score * 100).toFixed(2)}%`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function detail(c: Comparison): string {
  if (c.outcome === "error") return text(c.error ?? "error");
  if (c.outcome === "added") return "Not in the baseline";
  if (c.outcome === "removed") return "In the baseline, not in this run";
  const sides = (["dev", "prod"] as const)
    .filter((s) => c[s].unloadedImages.length > 0)
    .map((s) => `${s} was captured without ${plural(c[s].unloadedImages.length, "image")}`);
  return sides.join("; ");
}

function row(c: Comparison): string {
  const links = [link("dev", c.dev.url), link("prod", c.prod.url)].filter((l) => l !== null);
  const page = text(c.label) + (links.length ? ` (${links.join(", ")})` : "");
  const width = c.viewport > 0 ? String(c.viewport) : "";
  const gate = c.outcome === "fail" ? pct(c.failScore) : "";
  return `| ${c.outcome} | ${page} | ${width} | ${pct(c.diffScore)} | ${gate} | ${detail(c)} |`;
}

/** The comparisons that fail the run, highest score first; rows without a
 * score (errors, added, removed) after them, in the document's order. */
function failing(results: Results): Comparison[] {
  return results.comparisons
    .filter((c) => c.failsGate)
    .map((c, i) => ({ c, i }))
    .sort((a, b) => (b.c.diffScore ?? -1) - (a.c.diffScore ?? -1) || a.i - b.i)
    .map(({ c }) => c);
}

export interface SummaryOptions {
  /** The HTML report's path, named as where the images are. */
  report?: string;
}

/** The `--summary` Markdown for one run (RFC-0008, ADR-0051): verdict,
 * counts, and the comparisons that fail the run, sized and escaped for
 * GitHub's step summary. Pure, and built from the `--json` document, so the
 * two can't disagree. For people: no image (GitHub won't render a `data:`
 * one) and no stability promise; tools read `--json`. */
export function renderSummary(results: Results, opts: SummaryOptions = {}): string {
  const { summary: s, run } = results;
  const lines: string[] = [];
  lines.push(`## momus: ${results.verdict === "PASS" ? "✅ PASS" : "❌ FAIL"}`, "");
  const dev = link(text(run.devBaseUrl), run.devBaseUrl) ?? text(run.devBaseUrl);
  const prod = link(text(run.prodBaseUrl), run.prodBaseUrl) ?? text(run.prodBaseUrl);
  lines.push(`Run #${run.id} compared ${dev} against ${prod}.`, "");
  if (run.status !== "complete") {
    lines.push(`The run's status is "${text(run.status)}", not "complete", so it fails whatever the comparisons show.`, "");
  }
  lines.push(`${plural(s.total, "comparison")}: ${s.passed} passed, ${s.failed} failed, ${s.errored} errored, ` +
    `${s.unstable} unstable, ${s.added} added, ${s.removed} removed.`);
  if (s.unstable > 0) lines.push("Unstable comparisons are shown in the report but don't fail the run.");
  if (s.unloaded > 0) {
    lines.push(`${plural(s.unloaded, "comparison was", "comparisons were")} captured with images that didn't load. ` +
      "Their outcomes are unchanged, but a missing image can look like a change.");
  }
  lines.push("");

  const rows = failing(results);
  if (rows.length > 0) {
    lines.push("| Outcome | Page | Viewport | Score | Fail score | Detail |", "| --- | --- | --- | --- | --- | --- |");
    for (const c of rows.slice(0, SUMMARY_MAX_ROWS)) lines.push(row(c));
    lines.push("");
    if (rows.length > SUMMARY_MAX_ROWS) {
      lines.push(`…and ${plural(rows.length - SUMMARY_MAX_ROWS, "more comparison")} that ` +
        `${rows.length - SUMMARY_MAX_ROWS === 1 ? "fails" : "fail"} the run, in the report.`, "");
    }
  } else if (s.total > 0) {
    lines.push("Nothing fails the run.", "");
  }

  const footer = [`momus ${text(run.momusVersion ?? results.momusVersion)}`];
  footer.push(results.baseline ? `baseline captured ${text(results.baseline.createdAt)}` : "baseline capture time not recorded");
  if (opts.report) footer.push(`images in ${text(opts.report)}`);
  lines.push(footer.join(" · "));
  return lines.join("\n") + "\n";
}
