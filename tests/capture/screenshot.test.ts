// tests/capture/screenshot.test.ts
import { test, expect } from "bun:test";
import { capture, settleBudget } from "../../src/capture/screenshot";

const STAB = { waitUntil: "load" as const, settleMs: 0, timeoutMs: 1000, disableAnimations: true, mask: [], remove: [] };

// A fake browser whose context throws on newPage, so capture returns {ok:false}
// AFTER recording the context options — lets us assert the insecure threading
// without a real Chromium.
function fakeBrowser(record: (o: any) => void) {
  return {
    newContext: async (o: any) => {
      record(o);
      return { newPage: async () => { throw new Error("stop after context"); }, close: async () => {} };
    },
  } as any;
}

test("capture threads insecure through to the browser context", async () => {
  let opts: any;
  const res = await capture(fakeBrowser((o) => { opts = o; }), "https://x.example", 1280, STAB, true);
  expect(opts.ignoreHTTPSErrors).toBe(true);
  expect(res.ok).toBe(false); // newPage threw → recorded as error, never propagated
});

test("capture defaults to a secure context", async () => {
  let opts: any;
  await capture(fakeBrowser((o) => { opts = o; }), "https://x.example", 1280, STAB);
  expect(opts.ignoreHTTPSErrors).toBe(false);
});

// A fake browser that hands back a page recording every page.route() handler,
// then throws on goto so capture returns {ok:false} AFTER the routes are
// installed. Lets us drive the handler directly with synthetic requests.
function fakeRoutingBrowser(handlers: Function[]) {
  return {
    newContext: async () => ({
      newPage: async () => ({
        on: () => {}, // capture listens for failed image requests (ADR-0046)
        addInitScript: async () => {}, // and records <img> load errors in the page
        route: async (_pattern: string, handler: Function) => { handlers.push(handler); },
        goto: async () => { throw new Error("stop after route"); },
      }),
      close: async () => {},
    }),
  } as any;
}

/** Run the installed route handler against one request; return what it passed
 * to route.continue() (undefined = continued untouched). */
async function routeOnce(handler: Function, url: string, headers: Record<string, string>) {
  let passed: any = "not-called";
  const route = {
    continue: (arg?: any) => { passed = arg; },
    abort: (code?: string) => { passed = { aborted: code }; },
    // A request that gets the headers is fetched and answered instead.
    fetch: async (arg: any) => { passed = arg; return { status: () => 200, headers: () => ({}) }; },
    fulfill: () => {},
  };
  const request = {
    url: () => url, headers: () => headers, method: () => "GET", postDataBuffer: () => null,
    isNavigationRequest: () => false, resourceType: () => "other",
  };
  await handler(route, request);
  return passed;
}

const AUTH = { "CF-Access-Client-Id": "abc", "CF-Access-Client-Secret": "xyz" };

test("capture sends requestHeaders on same-origin requests", async () => {
  const handlers: Function[] = [];
  await capture(fakeRoutingBrowser(handlers), "https://x.example/page", 1280, STAB, false, AUTH);
  expect(handlers).toHaveLength(1);
  const passed = await routeOnce(handlers[0]!, "https://x.example/style.css", { "user-agent": "test" });
  expect(passed.headers).toEqual({ "user-agent": "test", ...AUTH });
  // Playwright would repeat the headers on a redirect it followed (ADR-0056).
  expect(passed.maxRedirects).toBe(0);
});

test("capture matches origin, not just hostname, when scoping headers", async () => {
  const handlers: Function[] = [];
  await capture(fakeRoutingBrowser(handlers), "https://x.example/page", 1280, STAB, false, AUTH);
  // Same host, different scheme → a different origin, so auth must not leak.
  const passed = await routeOnce(handlers[0]!, "http://x.example/style.css", { "user-agent": "test" });
  expect(passed).toBeUndefined();
});

test("capture withholds requestHeaders from cross-origin requests", async () => {
  const handlers: Function[] = [];
  await capture(fakeRoutingBrowser(handlers), "https://x.example/page", 1280, STAB, false, AUTH);
  // Regression guard: sending auth headers to a font CDN triggers a CORS
  // preflight the CDN rejects, silently blocking the web font download.
  const passed = await routeOnce(handlers[0]!, "https://fonts.gstatic.com/f.woff2", { "user-agent": "test" });
  expect(passed).toBeUndefined();
});

test("capture installs no route handler when requestHeaders is empty", async () => {
  const handlers: Function[] = [];
  await capture(fakeRoutingBrowser(handlers), "https://x.example/page", 1280, STAB, false, {});
  expect(handlers).toHaveLength(0);
});

test("capture installs no route handler when requestHeaders is omitted", async () => {
  const handlers: Function[] = [];
  await capture(fakeRoutingBrowser(handlers), "https://x.example/page", 1280, STAB, false);
  expect(handlers).toHaveLength(0);
});

test("capture aborts requests to a blocked host", async () => {
  const handlers: Function[] = [];
  await capture(fakeRoutingBrowser(handlers), "https://x.example/page", 1280, { ...STAB, blockHosts: ["*.tracker.example"] });
  expect(handlers).toHaveLength(1);
  expect(await routeOnce(handlers[0]!, "https://cdn.tracker.example/t.js", {})).toEqual({ aborted: "blockedbyclient" });
  expect(await routeOnce(handlers[0]!, "https://x.example/app.js", {})).toBeUndefined();
});

test("a blocked request is aborted before any header is added, even same-origin", async () => {
  const handlers: Function[] = [];
  await capture(fakeRoutingBrowser(handlers), "https://x.example/page", 1280, { ...STAB, blockHosts: ["x.example"] }, false, AUTH);
  expect(handlers).toHaveLength(1);
  expect(await routeOnce(handlers[0]!, "https://x.example/style.css", {})).toEqual({ aborted: "blockedbyclient" });
});

test("blockHosts and requestHeaders share one route handler", async () => {
  const handlers: Function[] = [];
  await capture(fakeRoutingBrowser(handlers), "https://x.example/page", 1280, { ...STAB, blockHosts: ["ads.example"] }, false, AUTH);
  expect(handlers).toHaveLength(1);
  const passed = await routeOnce(handlers[0]!, "https://x.example/style.css", { "user-agent": "test" });
  expect(passed.headers).toEqual({ "user-agent": "test", ...AUTH });
});

const DRUPAL = { requestHeadersHosts: ["*.drupal.example"] };

test("a requestHeadersHosts host gets requestHeaders", async () => {
  const handlers: Function[] = [];
  await capture(fakeRoutingBrowser(handlers), "https://x.example/page", 1280, STAB, false, AUTH, DRUPAL);
  expect(handlers).toHaveLength(1);
  const passed = await routeOnce(handlers[0]!, "https://main.drupal.example/files/a.jpg", { accept: "image/*" });
  expect(passed.headers).toEqual({ accept: "image/*", ...AUTH });
  // The page's own origin keeps getting them alongside the listed host.
  expect((await routeOnce(handlers[0]!, "https://x.example/app.js", {})).headers).toEqual(AUTH);
});

test("an unlisted cross-origin host still doesn't get requestHeaders", async () => {
  const handlers: Function[] = [];
  await capture(fakeRoutingBrowser(handlers), "https://x.example/page", 1280, STAB, false, AUTH, DRUPAL);
  expect(await routeOnce(handlers[0]!, "https://fonts.gstatic.com/f.woff2", {})).toBeUndefined();
  // *. covers subdomains only, as in blockHosts.
  expect(await routeOnce(handlers[0]!, "https://drupal.example/a.jpg", {})).toBeUndefined();
});

test("a listed host doesn't get requestHeaders over HTTP from an HTTPS page", async () => {
  const handlers: Function[] = [];
  await capture(fakeRoutingBrowser(handlers), "https://x.example/page", 1280, STAB, false, AUTH, DRUPAL);
  expect(await routeOnce(handlers[0]!, "http://main.drupal.example/a.jpg", {})).toBeUndefined();
});

test("a listed host gets requestHeaders over HTTP when the page is HTTP too", async () => {
  const handlers: Function[] = [];
  await capture(fakeRoutingBrowser(handlers), "http://localhost:3000/page", 1280, STAB, false, AUTH, DRUPAL);
  expect((await routeOnce(handlers[0]!, "http://main.drupal.example/a.jpg", {})).headers).toEqual(AUTH);
  expect((await routeOnce(handlers[0]!, "https://main.drupal.example/a.jpg", {})).headers).toEqual(AUTH);
});

test("a host both blocked and in requestHeadersHosts is blocked", async () => {
  const handlers: Function[] = [];
  await capture(fakeRoutingBrowser(handlers), "https://x.example/page", 1280,
    { ...STAB, blockHosts: ["main.drupal.example"] }, false, AUTH, DRUPAL);
  expect(await routeOnce(handlers[0]!, "https://main.drupal.example/a.jpg", {})).toEqual({ aborted: "blockedbyclient" });
});

test("requestHeadersHosts alone installs no route handler", async () => {
  // With no headers to send and nothing blocked, the list has nothing to do.
  const handlers: Function[] = [];
  await capture(fakeRoutingBrowser(handlers), "https://x.example/page", 1280, STAB, false, {}, DRUPAL);
  expect(handlers).toHaveLength(0);
});

test("capture blocks service workers only when hosts are blocked", async () => {
  let opts: any;
  await capture(fakeBrowser((o) => { opts = o; }), "https://x.example", 1280, { ...STAB, blockHosts: ["ads.example"] });
  expect(opts.serviceWorkers).toBe("block");
  await capture(fakeBrowser((o) => { opts = o; }), "https://x.example", 1280, STAB);
  expect(opts.serviceWorkers).toBeUndefined();
});

test("capture emulates the configured reducedMotion and colorScheme", async () => {
  let opts: any;
  await capture(fakeBrowser((o) => { opts = o; }), "https://x.example", 1280,
    { ...STAB, reducedMotion: "reduce", colorScheme: "dark" });
  expect(opts.reducedMotion).toBe("reduce");
  expect(opts.colorScheme).toBe("dark");
});

test("settleBudget holds back 5 s for the scroll, and never more than half", () => {
  expect(settleBudget(30000)).toBe(25000);
  expect(settleBudget(10000)).toBe(5000);
  expect(settleBudget(3000)).toBe(1500);
});

test("settleBudget is 0 when the budget is spent, so the wait is skipped", () => {
  expect(settleBudget(0)).toBe(0);
  expect(settleBudget(-200)).toBe(0);
});
