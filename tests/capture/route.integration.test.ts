// tests/capture/route.integration.test.ts
import { test, expect, beforeAll, afterAll } from "bun:test";
import { launchBrowser } from "../../src/capture/browser";
import { capture } from "../../src/capture/screenshot";
import { runSetup } from "../../src/capture/setup";
import { ConfigSchema } from "../../src/config/schema";
import { captureSeams } from "../../src/commands/capture-seams";
import { launchable } from "../helpers/engines";

const canLaunch = await launchable("chromium");
const maybe = canLaunch ? test : test.skip;
let browser: Awaited<ReturnType<typeof launchBrowser>>;
beforeAll(async () => { if (canLaunch) browser = await launchBrowser("chromium", "host", true); });
afterAll(async () => { await browser?.close(); });

const STAB = { waitUntil: "load" as const, settleMs: 0, timeoutMs: 5000, disableAnimations: true, mask: [], remove: [] };

/** The site at `localhost`, and a "third party" at `127.0.0.1` that counts the
 * requests it receives: a different host name, so it can be blocked on its own. */
function sites() {
  const tracker = { hits: 0 };
  const third = Bun.serve({
    port: 0,
    fetch: () => {
      tracker.hits++;
      return new Response("document.body.dataset.tracked = 'yes';", { headers: { "content-type": "text/javascript" } });
    },
  });
  const site = Bun.serve({
    port: 0,
    fetch: () => new Response(
      `<html><body><h1>hi</h1><script src="http://127.0.0.1:${third.port}/t.js"></script></body></html>`,
      { headers: { "content-type": "text/html" } }),
  });
  return { tracker, url: `http://localhost:${site.port}/`, stop: () => { site.stop(); third.stop(); } };
}

maybe("a blocked host is never contacted, and the page is still captured", async () => {
  const s = sites();
  try {
    const res = await capture(browser, s.url, 1280, { ...STAB, blockHosts: ["127.0.0.1"] });
    expect(res.ok).toBe(true);
    expect(s.tracker.hits).toBe(0);
  } finally { s.stop(); }
});

maybe("without blockHosts the same third party is contacted", async () => {
  // Guards the test above: it would pass vacuously if the script never loaded.
  const s = sites();
  try {
    const res = await capture(browser, s.url, 1280, STAB);
    expect(res.ok).toBe(true);
    expect(s.tracker.hits).toBe(1);
  } finally { s.stop(); }
});

maybe("setup blocks the same hosts", async () => {
  const s = sites();
  try {
    const config = ConfigSchema.parse({
      dev: s.url, prod: s.url, viewports: [1280],
      stabilize: { timeoutMs: 5000, blockHosts: ["127.0.0.1"] },
      setup: { steps: [{ goto: "/" }, { waitFor: "h1" }] },
    });
    await runSetup(browser, "prod", config);
    expect(s.tracker.hits).toBe(0);
  } finally { s.stop(); }
});

/** The site at `localhost` with one image on `127.0.0.1`, which, like an asset
 * host behind an auth proxy, serves the image only when the header arrives. */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const TOKEN = { "X-Momus-Token": "t0ken" };

function guardedAsset() {
  const asset = { authorized: 0, refused: 0 };
  const assets = Bun.serve({
    port: 0,
    fetch: (req) => {
      if (req.headers.get("x-momus-token") !== "t0ken") {
        asset.refused++;
        return new Response("login required", { status: 403 });
      }
      asset.authorized++;
      return new Response(PIXEL, { headers: { "content-type": "image/png" } });
    },
  });
  const site = Bun.serve({
    port: 0,
    fetch: () => new Response(
      `<html><body><h1>hi</h1><img src="http://127.0.0.1:${assets.port}/a.png" width="10" height="10"></body></html>`,
      { headers: { "content-type": "text/html" } }),
  });
  return { asset, url: `http://localhost:${site.port}/`, stop: () => { site.stop(); assets.stop(); } };
}

maybe("a requestHeadersHosts host gets the headers, so its image loads", async () => {
  const s = guardedAsset();
  try {
    const res = await capture(browser, s.url, 1280, STAB, false, TOKEN, { requestHeadersHosts: ["127.0.0.1"] });
    expect(res.ok).toBe(true);
    expect(s.asset).toEqual({ authorized: 1, refused: 0 });
    expect(res.ok && (res.unloadedImages ?? [])).toEqual([]);
  } finally { s.stop(); }
});

maybe("without requestHeadersHosts the same image is refused", async () => {
  // Guards the test above: the asset host is cross-origin, so by default it
  // gets no headers and the image fails.
  const s = guardedAsset();
  try {
    const res = await capture(browser, s.url, 1280, STAB, false, TOKEN);
    expect(res.ok).toBe(true);
    expect(s.asset.authorized).toBe(0);
    expect(s.asset.refused).toBeGreaterThan(0);
    expect(res.ok && res.unloadedImages?.length).toBe(1);
  } finally { s.stop(); }
});

maybe("setup sends the headers to requestHeadersHosts too", async () => {
  const s = guardedAsset();
  try {
    const config = ConfigSchema.parse({
      dev: s.url, prod: s.url, viewports: [1280],
      requestHeaders: TOKEN, requestHeadersHosts: ["127.0.0.1"],
      stabilize: { timeoutMs: 5000 },
      setup: { steps: [{ goto: "/" }, { waitFor: "img" }] },
    });
    await runSetup(browser, "prod", config);
    expect(s.asset.authorized).toBeGreaterThan(0);
    expect(s.asset.refused).toBe(0);
  } finally { s.stop(); }
});

maybe("both sides' captures pass requestHeadersHosts on", async () => {
  // captureSeams is where the config meets capture(); a field dropped there
  // would leave every test above passing.
  const s = guardedAsset();
  try {
    const config = ConfigSchema.parse({
      dev: s.url, prod: s.url, viewports: [1280],
      requestHeaders: TOKEN, requestHeadersHosts: ["127.0.0.1"],
      stabilize: { timeoutMs: 5000 },
    });
    const seams = captureSeams(browser, config);
    const prod = await seams.captureProd(s.url, 1280, config);
    const dev = await seams.getDev({ path: "/", viewport: 1280, devUrl: s.url, prodUrl: s.url });
    expect(prod.ok && dev.ok).toBe(true);
    expect(s.asset).toEqual({ authorized: 2, refused: 0 });
  } finally { s.stop(); }
});
