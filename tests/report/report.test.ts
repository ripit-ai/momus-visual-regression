// tests/report/report.test.ts
import { test, expect } from "bun:test";
import { openDb, startRun, saveComparison, finishRun } from "../../src/store/db";
import { writeReport } from "../../src/report/report";
import { rmSync } from "node:fs";

test("writeReport reads DB and writes an HTML file", async () => {
  const db = openDb(":memory:");
  const runId = startRun(db, { devBaseUrl: "https://dev", prodBaseUrl: "https://prod", configJson: "{}", startedAt: "t" });
  saveComparison(db, runId, {
    path: "/", viewport: 1280, devUrl: "d", prodUrl: "p",
    devImage: new Uint8Array([1]), prodImage: new Uint8Array([2]), diffImage: new Uint8Array([3]),
    width: 1, height: 1, diffPixels: 0, diffScore: 0, passed: true, status: "ok",
  });
  finishRun(db, runId, "complete", "t2");

  const out = `${import.meta.dir}/.tmp-report.html`;
  await writeReport(db, runId, out);
  const html = await Bun.file(out).text();
  expect(html).toContain("<title>momus report</title>");
  await Bun.file(out).delete();
});

test("writeReport uses the gate stored with the run, not the caller's", async () => {
  const db = openDb(":memory:");
  const runId = startRun(db, { devBaseUrl: "https://dev", prodBaseUrl: "https://prod", configJson: "{}", startedAt: "2026-10-17T09:00:00Z", allowAdded: true });
  saveComparison(db, runId, { path: "/new", viewport: 1280, devUrl: "d", prodUrl: "p", status: "added", devImage: new Uint8Array([1]) });
  finishRun(db, runId, "complete", "t2");
  const out = `${import.meta.dir}/.tmp-report-gate.html`;
  try {
    await writeReport(db, runId, out);
    const html = await Bun.file(out).text();
    expect(html).toContain('<header class="PASS">');
    expect(html).toContain(`run #${runId}`);
    expect(html).toContain("2026-10-17T09:00:00Z");
  } finally {
    await Bun.file(out).delete().catch(() => {});
  }
});

test("writeReport in link mode writes images next to the report", async () => {
  const db = openDb(":memory:");
  const runId = startRun(db, { devBaseUrl: "https://dev", prodBaseUrl: "https://prod", configJson: "{}", startedAt: "t" });
  saveComparison(db, runId, {
    path: "/", viewport: 1280, devUrl: "d", prodUrl: "p",
    devImage: new Uint8Array([1]), prodImage: new Uint8Array([2]), diffImage: new Uint8Array([3]),
    width: 1, height: 1, diffPixels: 0, diffScore: 0, passed: true, status: "ok",
  });
  finishRun(db, runId, "complete", "t2");
  const out = `${import.meta.dir}/.tmp-report-link.html`;
  try {
    await writeReport(db, runId, out, undefined, "link");
    const html = await Bun.file(out).text();
    expect(html).toContain('src=".tmp-report-link-images/0001-dev.png"');
    expect(html).not.toContain("data:image/png");
    expect(await Bun.file(`${import.meta.dir}/.tmp-report-link-images/0001-dev.png`).exists()).toBe(true);
  } finally {
    await Bun.file(out).delete().catch(() => {});
    rmSync(`${import.meta.dir}/.tmp-report-link-images`, { recursive: true, force: true });
  }
});

test("writeReport on a missing run throws", async () => {
  const db = openDb(":memory:");
  await expect(writeReport(db, 99, `${import.meta.dir}/.tmp-never.html`)).rejects.toThrow("run 99 not found");
});

test("writeFailuresReport writes one file: what didn't pass, every image inline", async () => {
  const { PNG } = await import("pngjs");
  const p = new PNG({ width: 8, height: 8 });
  p.data.fill(120);
  const img = new Uint8Array(PNG.sync.write(p));
  const { writeFailuresReport } = await import("../../src/report/report");
  const { readRun, readComparisons } = await import("../../src/store/db");
  const db = openDb(":memory:");
  const runId = startRun(db, { devBaseUrl: "https://dev", prodBaseUrl: "https://prod", configJson: "{}", startedAt: "t" });
  for (const [path, passed] of [["/ok", true], ["/changed", false]] as const) {
    saveComparison(db, runId, { path, viewport: 1280, devUrl: "d", prodUrl: "p", devImage: img, prodImage: img,
      diffImage: img, width: 8, height: 8, diffPixels: passed ? 0 : 9, diffScore: passed ? 0 : 0.14, passed, status: "ok" });
  }
  finishRun(db, runId, "complete", "t2");
  const out = `${import.meta.dir}/.tmp-failures.html`;
  try {
    await writeFailuresReport(readRun(db, runId)!, readComparisons(db, runId), out);
    const html = await Bun.file(out).text();
    expect(html).toContain('data-label="/changed"');
    expect(html).not.toContain('data-label="/ok"');
    expect(html).toContain("2 comparisons · 1 passed · 1 failed");
    expect(html).toContain("data:image/webp;base64,");
    expect(html).not.toMatch(/<img src="(?!data:)/);
    expect(await Bun.file(`${import.meta.dir}/.tmp-failures-images`).exists()).toBe(false);
  } finally {
    await Bun.file(out).delete().catch(() => {});
  }
});

test("outputClash names two outputs that are the same file, however the path is written", async () => {
  const { outputClash } = await import("../../src/report/report");
  expect(outputClash({ report: "r.html", "--json": "r.json", "--summary": undefined })).toBeNull();
  expect(outputClash({ report: "r.html", "--failures-report": "./x/../r.html" }))
    .toBe("report and --failures-report are the same file, ./x/../r.html. Give each its own.");
  // Nothing is lost by writing both here.
  expect(outputClash({ "--json": "/dev/null", "--summary": "/dev/null" })).toBeNull();
});

test("writtenFiles lists what a command wrote", async () => {
  const { writtenFiles } = await import("../../src/report/report");
  expect(writtenFiles(["r.html", undefined, undefined])).toBe("r.html");
  expect(writtenFiles(["r.html", "r.json", undefined])).toBe("r.html and r.json");
  expect(writtenFiles(["r.html", "r.json", "f.html"])).toBe("r.html, r.json and f.html");
});
