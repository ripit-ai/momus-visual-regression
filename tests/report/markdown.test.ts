// tests/report/markdown.test.ts
import { test, expect } from "bun:test";
import { renderSummary, SUMMARY_MAX_BYTES, SUMMARY_MAX_ROWS } from "../../src/report/markdown";
import { buildResults } from "../../src/report/results";
import type { RunRow } from "../../src/store/db";
import type { ComparisonRecord } from "../../src/types";

const run = (over: Partial<RunRow> = {}): RunRow => ({
  id: 7, startedAt: "2026-11-01T00:00:00Z", finishedAt: "2026-11-01T00:01:00Z", status: "complete",
  devBaseUrl: "https://dev.example.com", prodBaseUrl: "https://www.example.com", configJson: "{}",
  momusVersion: "1.2.0", engine: "chromium", engineVersion: "131.0", configHash: "abc",
  baselineId: 3,
  baselineJson: JSON.stringify({
    id: 3, createdAt: "2026-10-31T03:00:00.000Z", prodBaseUrl: "https://www.example.com", browser: "chromium",
    rendering: "pinned", viewports: [375, 1280], engineVersion: "131.0",
  }),
  allowAdded: false, allowRemoved: false, ci: {},
  ...over,
});

const page = (path: string, over: Partial<ComparisonRecord> = {}): ComparisonRecord => ({
  path, label: path, viewport: 1280, devUrl: `https://dev.example.com${path}`, prodUrl: `https://www.example.com${path}`,
  status: "ok", diffScore: 0, failScore: 0.01, passed: true, ...over,
});
const fail = (path: string, score: number) => page(path, { diffScore: score, passed: false });
const errored = (path: string, error: string) =>
  page(path, { status: "error", error, diffScore: undefined, failScore: undefined, passed: undefined });

const md = (rows: ComparisonRecord[], over: Partial<RunRow> = {}) =>
  renderSummary(buildResults(run(over), rows), { report: "momus-report.html" });
const tableRows = (s: string) => s.split("\n").filter((l) => l.startsWith("| ") && !l.startsWith("| Outcome") && !l.startsWith("| ---"));

test("a passing run: verdict, counts, no table, and the footer", () => {
  const s = md([page("/"), page("/about")]);
  expect(s).toStartWith("## momus: ✅ PASS\n");
  expect(s).toContain("Run 7 compared [https://dev.example.com](<https://dev.example.com>) against " +
    "[https://www.example.com](<https://www.example.com>).");
  expect(s).toContain("2 comparisons: 2 passed, 0 failed, 0 errored, 0 unstable, 0 added, 0 removed.");
  expect(s).toContain("Nothing fails the run.");
  expect(tableRows(s)).toEqual([]);
  expect(s).toEndWith("momus 1.2.0 · baseline captured 2026-10-31T03:00:00.000Z · images in momus-report.html\n");
});

test("every comparison that fails the run is listed, highest score first, then those without a score", () => {
  const added = page("/new", { status: "added", diffScore: undefined, passed: undefined });
  const removed = page("/old", { status: "removed", diffScore: undefined, passed: undefined });
  const unstable = page("/carousel", { status: "unstable", diffScore: 0.2, passed: false });
  const s = md([page("/ok"), fail("/a", 0.02), errored("/broken", "Timeout 15000ms exceeded"),
    fail("/b", 0.3), added, removed, unstable]);
  expect(s).toStartWith("## momus: ❌ FAIL\n");
  expect(s).toContain("7 comparisons: 1 passed, 2 failed, 1 errored, 1 unstable, 1 added, 1 removed.");
  expect(s).toContain("Unstable comparisons are shown in the report but don't fail the run.");
  expect(tableRows(s)).toEqual([
    "| fail | /b ([dev](<https://dev.example.com/b>), [prod](<https://www.example.com/b>)) | 1280 | 30.00% | 1.00% |  |",
    "| fail | /a ([dev](<https://dev.example.com/a>), [prod](<https://www.example.com/a>)) | 1280 | 2.00% | 1.00% |  |",
    "| error | /broken ([dev](<https://dev.example.com/broken>), [prod](<https://www.example.com/broken>)) | 1280 |  |  | Timeout 15000ms exceeded |",
    "| added | /new ([dev](<https://dev.example.com/new>), [prod](<https://www.example.com/new>)) | 1280 |  |  | Not in the baseline |",
    "| removed | /old ([dev](<https://dev.example.com/old>), [prod](<https://www.example.com/old>)) | 1280 |  |  | In the baseline, not in this run |",
  ]);
});

test("added and removed targets the run's gate allows aren't listed", () => {
  const added = page("/new", { status: "added", diffScore: undefined, passed: undefined });
  const s = md([page("/"), added], { allowAdded: true });
  expect(s).toStartWith("## momus: ✅ PASS\n");
  expect(tableRows(s)).toEqual([]);
});

test("the table stops at the cap and says how many more there are", () => {
  const rows = Array.from({ length: SUMMARY_MAX_ROWS + 10 }, (_, i) => fail(`/p${i}`, 0.5 - i / 1000));
  const s = md(rows);
  expect(tableRows(s)).toHaveLength(SUMMARY_MAX_ROWS);
  expect(tableRows(s)[0]).toContain("| /p0 ");
  expect(s).toContain("…and 10 more comparisons that fail the run, in the report.");
  expect(md(rows.slice(0, SUMMARY_MAX_ROWS + 1))).toContain("…and 1 more comparison that fails the run, in the report.");
});

test("a source-level error, which has no viewport, leaves the column empty", () => {
  const s = md([{ ...errored("/", "sitemap fetch failed"), viewport: 0 }]);
  expect(tableRows(s)[0]).toMatch(/^\| error \| \/ \(.*\) \|  \|  \|  \| sitemap fetch failed \|$/);
});

test("labels and errors can't break the table or inject Markdown", () => {
  const nasty = errored("/a|b", "line one | *bold* <img src=x>\n    Call log:\n  - [link](javascript:x) `code` & _em_");
  const row = tableRows(md([{ ...nasty, label: "my|label <b>" }]))[0]!;
  expect(row).not.toContain("\n");
  // Only the seven cell borders are unescaped pipes.
  expect(row.match(/(?<!\\)\|/g)).toHaveLength(7);
  expect(row).toContain("my\\|label \\<b\\>");
  expect(row).toContain("line one \\| \\*bold\\* \\<img src=x\\> Call log: - \\[link\\](javascript:x) \\`code\\` \\& \\_em\\_");
  // In a URL they're percent-encoded instead.
  expect(row).toContain("[dev](<https://dev.example.com/a%7Cb>)");
});

test("long text is trimmed, and only http(s) URLs of a sane length are linked", () => {
  const long = "x".repeat(5000);
  const row = tableRows(md([{ ...errored(`/${long}`, long), label: long, devUrl: "file:///etc/passwd" }]))[0]!;
  // The label, trimmed to 200 characters, with no links after it.
  expect(row).toStartWith(`| error | ${"x".repeat(199)}… | 1280 |`);
  expect(row).not.toContain("file:");
  expect(row).not.toContain("[prod]"); // over 2048 characters
  expect(row.length).toBeLessThan(1000);
});

test("comparisons captured without their images are counted and named", () => {
  const holed = { ...fail("/hero", 0.4), prodUnloadedImages: [{ url: "https://img.example.com/a.jpg", state: "failed" as const }],
    devUnloadedImages: [{ url: "https://img.example.com/a.jpg", state: "failed" as const }, { url: "https://img.example.com/b.jpg", state: "pending" as const }] };
  const s = md([holed]);
  expect(s).toContain("1 comparison was captured with images that didn't load.");
  expect(tableRows(s)[0]).toEndWith("| dev was captured without 2 images; prod was captured without 1 image |");
});

test("a run that didn't complete says so, and fails", () => {
  const s = md([page("/")], { status: "failed" });
  expect(s).toStartWith("## momus: ❌ FAIL\n");
  expect(s).toContain(`The run's status is "failed", not "complete", so it fails whatever the comparisons show.`);
  expect(s).not.toContain("Nothing fails the run.");
});

test("text GitHub would turn into a mention, reference or link is broken up", () => {
  const z = "\u200b";
  const row = tableRows(md([errored("/@alice", "see @org/team #12 GH-34 https://x.example/y www.example.com")]))[0]!;
  expect(row).toContain(`| /@${z}alice ([dev](<https://dev.example.com/@alice>)`);
  expect(row).toContain(`see @${z}org/team #${z}12 GH-${z}34 https:${z}//x.example/y www${z}.example.com`);
});

test("credentials in a URL are dropped, linked or not, and before the trim", () => {
  const s = md([
    { ...errored("/a", "net::ERR_FAILED at https://u:p%40ss@dev.example.com/a"), devUrl: "https://u:p%40ss@dev.example.com/a" },
    errored("/b", `${"x".repeat(180)} https://u:p%40ss${"s".repeat(40)}@dev.example.com/b`),
  ], { devBaseUrl: "https://u:p%40ss@dev.example.com" });
  expect(s).toContain("compared [https://dev.example.com](<https://dev.example.com>)");
  expect(s).toContain("[dev](<https://dev.example.com/a>)");
  expect(s).not.toContain("u:p");
  // An @ in a path isn't a credential.
  expect(md([fail("/@alice", 0.1)])).toContain("(<https://dev.example.com/@alice>)");
});

test("a run from before baselines were recorded says the capture time is unknown", () => {
  const s = md([page("/")], { baselineJson: undefined, momusVersion: undefined });
  expect(s).toContain("baseline capture time not recorded");
  expect(s).toMatch(/^momus \S+ · /m); // falls back to the writing momus's version
});

test("long URLs stop the table early, so the file still fits in a GitHub comment", () => {
  // Non-ASCII, so bytes and characters differ.
  const rows = Array.from({ length: 50 }, (_, i) => fail(`/é${"a".repeat(700)}${i}`, 0.5));
  const s = md(rows);
  expect(new TextEncoder().encode(s).length).toBeLessThanOrEqual(SUMMARY_MAX_BYTES);
  const shown = tableRows(s).length;
  expect(shown).toBeGreaterThan(20);
  expect(shown).toBeLessThan(50);
  expect(s).toContain(`…and ${50 - shown} more comparisons that fail the run, in the report.`);
  expect(s).toEndWith("images in momus-report.html\n");
});

test("500 failing comparisons with long text stay under the size limit", () => {
  const long = "y".repeat(3000);
  const rows = Array.from({ length: 500 }, (_, i) =>
    i % 2 ? errored(`/${long}/${i}`, long) : { ...fail(`/${long}/${i}`, 0.5), label: long });
  const bytes = new TextEncoder().encode(md(rows)).length;
  expect(bytes).toBeLessThanOrEqual(SUMMARY_MAX_BYTES);
});
