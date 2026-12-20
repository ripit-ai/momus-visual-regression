// tests/report/images.test.ts
import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, readdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import { embedImages, FAILURES_LIMITS, failuresImages, imagesDir, prepareImages } from "../../src/report/images";
import type { ComparisonRecord } from "../../src/types";

function png(w: number, h: number): Uint8Array {
  const p = new PNG({ width: w, height: h });
  p.data.fill(200);
  return new Uint8Array(PNG.sync.write(p));
}

const small = png(4, 4);
const row = (r: Partial<ComparisonRecord> = {}): ComparisonRecord => ({
  path: "/", viewport: 1280, devUrl: "d", prodUrl: "p", status: "ok", passed: true, diffScore: 0,
  devImage: small, prodImage: small, diffImage: small, ...r,
});

async function inTmp(fn: (dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(import.meta.dir, ".tmp-images-"));
  try { await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("imagesDir strips the extension and sits beside the report", () => {
  expect(imagesDir("reports/my report.html")).toBe("reports/my report-images");
  expect(imagesDir("out")).toBe("out-images");
});

test("embed writes nothing and returns data URIs", () => inTmp(async (dir) => {
  const out = join(dir, "r.html");
  const src = await prepareImages([row()], "embed", out);
  expect(src(row(), "dev")!.src).toStartWith("data:image/png;base64,");
  expect(src).toBe(embedImages);
  expect(existsSync(imagesDir(out))).toBe(false);
}));

test("link writes each present side and returns relative srcs", () => inTmp(async (dir) => {
  const out = join(dir, "my report.html");
  const rows = [row(), row({ diffImage: undefined })];
  const src = await prepareImages(rows, "link", out);
  expect(readdirSync(imagesDir(out)).sort())
    .toEqual(["0001-dev.png", "0001-diff.png", "0001-prod.png", "0002-dev.png", "0002-prod.png"]);
  expect(src(rows[0]!, "dev")).toEqual({ src: "my%20report-images/0001-dev.png" });
  expect(src(rows[1]!, "diff")).toBeUndefined();
}));

test("thumbnails embeds previews and links originals", () => inTmp(async (dir) => {
  const out = join(dir, "r.html");
  const big = png(1280, 100);
  const rows = [row({ devImage: big })];
  const ref = (await prepareImages(rows, "thumbnails", out))(rows[0]!, "dev")!;
  expect(ref.src).toStartWith("data:image/webp;base64,");
  expect((await new Bun.Image(Buffer.from(ref.src.split(",")[1]!, "base64")).metadata()).width).toBe(400);
  expect(ref.full).toBe("r-images/0001-dev.png");
  expect(readFileSync(join(imagesDir(out), "0001-dev.png")).equals(Buffer.from(big))).toBe(true);
}));

test("thumbnails skips rows without images", () => inTmp(async (dir) => {
  const out = join(dir, "r.html");
  const rows = [row({ status: "error", error: "boom", devImage: undefined, prodImage: undefined, diffImage: undefined })];
  const src = await prepareImages(rows, "thumbnails", out);
  expect(src(rows[0]!, "dev")).toBeUndefined();
  expect(readdirSync(imagesDir(out))).toEqual([]);
}));

test("a re-render removes stale images but keeps other files", () => inTmp(async (dir) => {
  const out = join(dir, "r.html");
  await prepareImages([row(), row()], "link", out);
  writeFileSync(join(imagesDir(out), "notes.txt"), "mine");
  await prepareImages([row()], "link", out);
  expect(readdirSync(imagesDir(out)).sort()).toEqual(["0001-dev.png", "0001-diff.png", "0001-prod.png", "notes.txt"]);
}));

test("an image that won't decode falls back to its link instead of aborting the report", () => inTmp(async (dir) => {
  const out = join(dir, "r.html");
  const rows = [row({ devImage: new Uint8Array([1, 2, 3]), prodImage: new Uint8Array() })];
  const src = await prepareImages(rows, "thumbnails", out);
  expect(src(rows[0]!, "dev")).toEqual({ src: "r-images/0001-dev.png" });
  expect(src(rows[0]!, "prod")).toEqual({ src: "r-images/0001-prod.png" });
  expect(src(rows[0]!, "diff")!.src).toStartWith("data:image/webp;base64,");
}));

const failed = (r: Partial<ComparisonRecord> = {}) => row({ passed: false, diffScore: 0.2, ...r });
const decoded = (uri: string) => new Bun.Image(Buffer.from(uri.split(",")[1]!, "base64")).metadata();

test("fullSizeImages failures: a passed row gets a preview and no file, a failed one keeps its original", () => inTmp(async (dir) => {
  const out = join(dir, "r.html");
  const big = png(1280, 100);
  const rows = [failed({ devImage: big }), row({ devImage: big })];
  const src = await prepareImages(rows, "thumbnails", out, "failures");
  expect(src(rows[0]!, "dev")).toMatchObject({ full: "r-images/0001-dev.png", preview: true });
  const pass = src(rows[1]!, "dev")!;
  expect(pass.full).toBeUndefined();
  expect(pass.preview).toBe(true);
  expect((await decoded(pass.src)).width).toBe(400);
  expect(readdirSync(imagesDir(out)).sort()).toEqual(["0001-dev.png", "0001-diff.png", "0001-prod.png"]);
}));

test("fullSizeImages failures in link mode: failures linked, passes previewed inline", () => inTmp(async (dir) => {
  const out = join(dir, "r.html");
  const rows = [failed(), row()];
  const src = await prepareImages(rows, "link", out, "failures");
  expect(src(rows[0]!, "prod")).toEqual({ src: "r-images/0001-prod.png" });
  expect(src(rows[1]!, "prod")).toMatchObject({ preview: true });
  expect(src(rows[1]!, "prod")!.src).toStartWith("data:image/webp;base64,");
  expect(readdirSync(imagesDir(out)).filter((f) => f.startsWith("0002"))).toEqual([]);
}));

test("fullSizeImages failures in embed mode: one file, originals only for what didn't pass", () => inTmp(async (dir) => {
  const out = join(dir, "r.html");
  const rows = [failed(), row(), row({ status: "error", error: "boom", passed: undefined })];
  const src = await prepareImages(rows, "embed", out, "failures");
  expect(src(rows[0]!, "dev")).toEqual({ src: embedImages(rows[0]!, "dev")!.src });
  expect(src(rows[1]!, "dev")).toMatchObject({ preview: true });
  // An error isn't a pass: it keeps what it has at full size.
  expect(src(rows[2]!, "dev")!.src).toStartWith("data:image/png;base64,");
  expect(existsSync(imagesDir(out))).toBe(false);
}));

test("fullSizeImages all is the default and changes nothing", () => inTmp(async (dir) => {
  const out = join(dir, "r.html");
  expect(await prepareImages([row()], "embed", out)).toBe(embedImages);
  expect(await prepareImages([row()], "embed", out, "all")).toBe(embedImages);
}));

test("failuresImages are lossless WebP: the same pixels as the capture", async () => {
  const p = new PNG({ width: 300, height: 200 });
  for (let i = 0; i < p.data.length; i += 4) p.data.set([(i * 7) % 256, (i * 13) % 256, (i * 3) % 256, 255], i);
  const capture = new Uint8Array(PNG.sync.write(p));
  const r = failed({ devImage: capture });
  const ref = (await failuresImages([r]))(r, "dev")!;
  expect(ref.src).toStartWith("data:image/webp;base64,");
  expect(ref.preview).toBeUndefined();
  const back = PNG.sync.read(Buffer.from(await new Bun.Image(Buffer.from(ref.src.split(",")[1]!, "base64")).png().bytes()));
  expect([back.width, back.height]).toEqual([300, 200]);
  expect(Buffer.compare(back.data, p.data)).toBe(0);
});

test("failuresImages keeps a side too tall for WebP as PNG", async () => {
  const r = failed({ devImage: png(375, 17000) });
  expect((await failuresImages([r]))(r, "dev")!.src).toStartWith("data:image/png;base64,");
});

test("failuresImages: full size for the first rows that fit the budget, previews from the first that doesn't", async () => {
  const big = png(1280, 400);
  const rows = [failed({ devImage: big, path: "/worst" }), failed({ devImage: big, path: "/next" }), failed({ path: "/small" })];
  const first = await failuresImages(rows.slice(0, 1));
  const one = (["dev", "prod", "diff"] as const).reduce((n, side) => n + first(rows[0]!, side)!.src.length, 0);
  const src = await failuresImages(rows, { fullSize: one, total: one * 10 });
  expect(src(rows[0]!, "dev")!.preview).toBeUndefined();
  expect(src(rows[1]!, "dev")!.preview).toBe(true);
  // Smaller, but after the cut: worst first means the first N, not whatever fits.
  expect(src(rows[2]!, "dev")!.preview).toBe(true);
  expect(src(rows[1]!, "dev")!.full).toBeUndefined();
});

test("failuresImages counts previews too: past the total, rows have no images", async () => {
  const rows = Array.from({ length: 6 }, (_, i) => failed({ path: `/${i}`, devImage: png(1280, 400) }));
  const size = (src: Awaited<ReturnType<typeof failuresImages>>, r: ComparisonRecord) =>
    (["dev", "prod", "diff"] as const).reduce((n, side) => n + src(r, side)!.src.length, 0);
  const one = size(await failuresImages(rows.slice(0, 1), { fullSize: 0, total: Infinity }), rows[0]!);
  const total = one * 3 + 1; // room for three rows of previews
  const src = await failuresImages(rows, { fullSize: 0, total });
  expect(rows.map((r) => (src(r, "dev")!.omitted ? "none" : src(r, "dev")!.preview ? "preview" : "full")))
    .toEqual(["preview", "preview", "preview", "none", "none", "none"]);
  expect(rows.reduce((n, r) => n + size(src, r), 0)).toBeLessThanOrEqual(total);
});

test("the failures report keeps room for previews within its total", () => {
  expect(FAILURES_LIMITS).toEqual({ fullSize: 75_000_000, total: 100_000_000 });
});

test("failuresImages skips sides a row doesn't have", async () => {
  const r = failed({ status: "error", error: "boom", prodImage: undefined, diffImage: undefined, passed: undefined });
  const src = await failuresImages([r]);
  expect(src(r, "dev")).toBeDefined();
  expect(src(r, "prod")).toBeUndefined();
});
