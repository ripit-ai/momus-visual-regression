// tests/commands/report.test.ts
import { test, expect, afterEach, spyOn, mock } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { reportCommand } from "../../src/commands/report";
import { parseCliArgs } from "../../src/cli";
import { openDb, startRun, saveComparison, finishRun } from "../../src/store/db";

let dir = "";
afterEach(() => { mock.restore(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

function project(): { cfg: string; db: string; out: string } {
  dir = mkdtempSync(join(import.meta.dir, ".tmp-report-cmd-"));
  const db = join(dir, "m.sqlite"), out = join(dir, "r.html"), cfg = join(dir, "momus.config.json");
  writeFileSync(cfg, JSON.stringify({ dev: "https://d.example.com", prod: "https://p.example.com", output: { db, report: out } }));
  return { cfg, db, out };
}
function seed(dbPath: string, n: number): number[] {
  const db = openDb(dbPath);
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    const id = startRun(db, { devBaseUrl: "d", prodBaseUrl: "p", configJson: "{}", startedAt: `t${i}` });
    saveComparison(db, id, { path: `/${i}`, viewport: 1280, devUrl: "d", prodUrl: "p", status: "ok", diffScore: 0, passed: true });
    finishRun(db, id, "complete", "f");
    ids.push(id);
  }
  db.close();
  return ids;
}
const quiet = () => { spyOn(console, "log").mockImplementation(() => {}); spyOn(console, "error").mockImplementation(() => {}); };

test("renders the latest run by default", async () => {
  quiet();
  const p = project();
  const ids = seed(p.db, 2);
  expect(await reportCommand(parseCliArgs(["report", "--config", p.cfg]))).toBe(0);
  const html = await Bun.file(p.out).text();
  expect(html).toContain(`run #${ids[1]}`);
  expect(html).toContain("/1");
});

test("--run renders an older run", async () => {
  quiet();
  const p = project();
  const ids = seed(p.db, 2);
  expect(await reportCommand(parseCliArgs(["report", "--config", p.cfg, "--run", String(ids[0])]))).toBe(0);
  expect(await Bun.file(p.out).text()).toContain(`run #${ids[0]}`);
});

test("an unknown run id exits 2 and lists the available ids", async () => {
  const p = project();
  seed(p.db, 2);
  spyOn(console, "log").mockImplementation(() => {});
  const err = spyOn(console, "error").mockImplementation(() => {});
  expect(await reportCommand(parseCliArgs(["report", "--config", p.cfg, "--run", "99"]))).toBe(2);
  expect(String(err.mock.calls.at(-1)?.[0])).toContain("Available: 1, 2");
});

test("a missing DB exits 2 without creating one", async () => {
  quiet();
  const p = project();
  expect(await reportCommand(parseCliArgs(["report", "--config", p.cfg]))).toBe(2);
  expect(existsSync(p.db)).toBe(false);
});

test("a DB with no runs exits 2", async () => {
  quiet();
  const p = project();
  openDb(p.db).close();
  expect(await reportCommand(parseCliArgs(["report", "--config", p.cfg]))).toBe(2);
});

test("a failed run still renders (exit 0) but warns on stderr with its status", async () => {
  const p = project();
  const db = openDb(p.db);
  const id = startRun(db, { devBaseUrl: "d", prodBaseUrl: "p", configJson: "{}", startedAt: "t" });
  finishRun(db, id, "failed", "f");
  db.close();
  spyOn(console, "log").mockImplementation(() => {});
  const err = spyOn(console, "error").mockImplementation(() => {});
  expect(await reportCommand(parseCliArgs(["report", "--config", p.cfg]))).toBe(0);
  expect(err.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(new RegExp(`run #${id}.*failed`));
  const html = await Bun.file(p.out).text();
  expect(html).toContain("momus — FAIL");
});

test("a complete run does not warn", async () => {
  const p = project();
  seed(p.db, 1);
  spyOn(console, "log").mockImplementation(() => {});
  const err = spyOn(console, "error").mockImplementation(() => {});
  expect(await reportCommand(parseCliArgs(["report", "--config", p.cfg]))).toBe(0);
  expect(err).not.toHaveBeenCalled();
});

test("--json writes the results document for the rendered run", async () => {
  quiet();
  const p = project();
  const ids = seed(p.db, 2);
  const json = join(dir, "results.json");
  expect(await reportCommand(parseCliArgs(["report", "--config", p.cfg, "--run", String(ids[0]), "--json", json]))).toBe(0);
  const doc = await Bun.file(json).json();
  expect(doc).toMatchObject({ schemaVersion: 1, verdict: "PASS", run: { id: ids[0] } });
  expect(doc.comparisons.map((c: { path: string }) => c.path)).toEqual(["/0"]);
  expect(existsSync(p.out)).toBe(true);
});

test("--summary writes the Markdown summary, alone or beside --json", async () => {
  quiet();
  const log = spyOn(console, "log").mockImplementation(() => {});
  const p = project();
  const db = openDb(p.db);
  const id = startRun(db, { devBaseUrl: "https://d.example.com", prodBaseUrl: "https://p.example.com", configJson: "{}", startedAt: "t" });
  saveComparison(db, id, { path: "/a", viewport: 375, devUrl: "https://d.example.com/a", prodUrl: "https://p.example.com/a",
    status: "ok", diffScore: 0.2, failScore: 0.01, passed: false });
  finishRun(db, id, "complete", "f");
  db.close();
  const summary = join(dir, "summary.md"), json = join(dir, "results.json");

  expect(await reportCommand(parseCliArgs(["report", "--config", p.cfg, "--summary", summary]))).toBe(0);
  const s = await Bun.file(summary).text();
  expect(s).toStartWith("## momus: ❌ FAIL\n");
  expect(s).toContain("| fail | /a ([dev](<https://d.example.com/a>), [prod](<https://p.example.com/a>)) | 375 | 20.00% | 1.00% |");
  expect(existsSync(json)).toBe(false);
  expect(log).toHaveBeenLastCalledWith(`Wrote ${p.out} and ${summary} for run #${id}.`);

  expect(await reportCommand(parseCliArgs(["report", "--config", p.cfg, "--json", json, "--summary", summary]))).toBe(0);
  expect((await Bun.file(json).json()).verdict).toBe("FAIL");
  expect(log).toHaveBeenLastCalledWith(`Wrote ${p.out}, ${json} and ${summary} for run #${id}.`);
});

test("--json names the linked PNGs, which exist", async () => {
  quiet();
  const p = project();
  const db = openDb(p.db);
  const id = startRun(db, { devBaseUrl: "d", prodBaseUrl: "p", configJson: "{}", startedAt: "t" });
  const png = new Uint8Array([137, 80, 78, 71]);
  saveComparison(db, id, { path: "/a", viewport: 375, devUrl: "d", prodUrl: "p", status: "ok", diffScore: 0.2,
    failScore: 0.01, passed: false, devImage: png, prodImage: png, diffImage: png });
  finishRun(db, id, "complete", "f");
  db.close();
  const json = join(dir, "results.json");
  expect(await reportCommand(parseCliArgs(["report", "--config", p.cfg, "--report-images", "link", "--json", json]))).toBe(0);
  const [c] = (await Bun.file(json).json()).comparisons;
  expect(c.outcome).toBe("fail");
  expect(c.dev.image.file).toBe(join(dir, "r-images", "0001-dev.png"));
  expect(existsSync(c.dev.image.file)).toBe(true);
});

test("--failures-report writes the failures page beside the report, and full-size images for failures only", async () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  spyOn(console, "error").mockImplementation(() => {});
  const p = project();
  writeFileSync(p.cfg, JSON.stringify({ dev: "https://d.example.com", prod: "https://p.example.com",
    output: { db: p.db, report: p.out, reportImages: "thumbnails", fullSizeImages: "failures" } }));
  const { PNG } = await import("pngjs");
  const img = new PNG({ width: 4, height: 4 });
  img.data.fill(90);
  const png = new Uint8Array(PNG.sync.write(img));
  const db = openDb(p.db);
  const id = startRun(db, { devBaseUrl: "d", prodBaseUrl: "p", configJson: "{}", startedAt: "t" });
  saveComparison(db, id, { path: "/a", viewport: 375, devUrl: "d", prodUrl: "p", status: "ok", diffScore: 0.2,
    failScore: 0, passed: false, devImage: png, prodImage: png, diffImage: png });
  saveComparison(db, id, { path: "/b", viewport: 375, devUrl: "d", prodUrl: "p", status: "ok", diffScore: 0,
    failScore: 0, passed: true, devImage: png, prodImage: png, diffImage: png });
  finishRun(db, id, "complete", "f");
  db.close();
  const failures = join(dir, "failures.html");
  expect(await reportCommand(parseCliArgs(["report", "--config", p.cfg, "--failures-report", failures]))).toBe(0);
  expect(await Bun.file(failures).text()).toContain('data-label="/a"');
  // The full report linked /a's originals and kept only previews of /b.
  expect(existsSync(join(dir, "r-images", "0001-dev.png"))).toBe(true);
  expect(existsSync(join(dir, "r-images", "0002-dev.png"))).toBe(false);
  expect(log).toHaveBeenCalledWith(`Wrote ${p.out} and ${failures} for run #${id}.`);
});

test("two outputs at one path exit 2, before either is written", async () => {
  const p = project();
  seed(p.db, 1);
  spyOn(console, "log").mockImplementation(() => {});
  const err = spyOn(console, "error").mockImplementation(() => {});
  for (const flag of ["--failures-report", "--json", "--summary"]) {
    expect(await reportCommand(parseCliArgs(["report", "--config", p.cfg, flag, p.out]))).toBe(2);
    expect(String(err.mock.calls.at(-1)?.[0])).toContain(`output.report (--out) and ${flag} are the same file`);
  }
  expect(existsSync(p.out)).toBe(false);
  // The baseline lives in the DB: losing it to a mistyped flag would be worse.
  expect(await reportCommand(parseCliArgs(["report", "--config", p.cfg, "--json", p.db]))).toBe(2);
  expect(await reportCommand(parseCliArgs(["report", "--config", p.cfg]))).toBe(0);
});
