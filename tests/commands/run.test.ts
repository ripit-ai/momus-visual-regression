// tests/commands/run.test.ts
import { test, expect, spyOn, mock, afterEach } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseCliArgs } from "../../src/cli";
import { resultLine, runCommand } from "../../src/commands/run";
import type { ComparisonRecord } from "../../src/types";

const row = (status: ComparisonRecord["status"]): ComparisonRecord =>
  ({ path: "/", viewport: 1, devUrl: "d", prodUrl: "p", status });

test("the result line is unchanged when nothing is unstable", () => {
  expect(resultLine("r.html", 3, [row("ok")], 0)).toBe("Wrote r.html for run #3 (1 comparisons). Exit 0.");
});

test("the result line names unstable targets, so CI logs show them", () => {
  expect(resultLine("r.html", 3, [row("ok"), row("unstable"), row("unstable")], 0))
    .toBe("Wrote r.html for run #3 (3 comparisons; 2 unstable, not gated). Exit 0.");
});

test("the result line names comparisons captured without their images", () => {
  const holed: ComparisonRecord = { ...row("ok"), prodUnloadedImages: [{ url: "https://x/a.jpg", state: "failed" }] };
  expect(resultLine("r.html", 3, [row("ok"), holed], 1))
    .toBe("Wrote r.html for run #3 (2 comparisons; 1 with images that did not load). Exit 1.");
});

afterEach(() => mock.restore());

test("run refuses two outputs at one path before it opens the DB or a browser", async () => {
  const dir = mkdtempSync(join(import.meta.dir, ".tmp-run-cmd-"));
  try {
    const db = join(dir, "m.sqlite"), report = join(dir, "r.html"), cfg = join(dir, "momus.config.json");
    writeFileSync(cfg, JSON.stringify({ dev: "https://d.example.com", prod: "https://p.example.com", output: { db, report } }));
    const err = spyOn(console, "error").mockImplementation(() => {});
    expect(await runCommand(parseCliArgs(["run", "--config", cfg, "--failures-report", report]))).toBe(2);
    expect(String(err.mock.calls.at(-1)?.[0])).toContain("are the same file");
    expect(existsSync(db)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
