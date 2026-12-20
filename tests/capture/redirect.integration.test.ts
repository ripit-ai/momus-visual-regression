import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import type { Page } from "playwright-core";
import { launchBrowser, newContext } from "../../src/capture/browser";
import { navigate, routeRequests } from "../../src/capture/route";
import { capture } from "../../src/capture/screenshot";
import { TEST_ENGINES, launchable } from "../helpers/engines";

const STAB = { waitUntil: "load" as const, settleMs: 0, timeoutMs: 5000, disableAnimations: true, mask: [], remove: [] };
const TOKEN = { "X-Momus-Token": "t0ken" };
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const html = (body: string, headers = {}) => new Response(`<html><body>${body}</body></html>`, { headers: { "content-type": "text/html", ...headers } });
const to = (location: string, status = 302, headers = {}) => new Response(null, { status, headers: { location, ...headers } });

type Handler = (req: Request, u: URL) => Response | Promise<Response>;

/** A site at `localhost` and another host at `127.0.0.1`, recording every
 * request as "METHOD /path token?". */
function world(site: (other: string) => Handler, other: (site: string) => Handler = () => () => new Response(PIXEL, { headers: { "content-type": "image/png" } })) {
  const seen = { site: [] as string[], other: [] as string[] };
  let siteUrl = "";
  const record = (list: string[], h: () => Handler) => async (req: Request) => {
    const u = new URL(req.url);
    if (u.pathname !== "/favicon.ico") list.push(`${req.method} ${u.pathname}${req.headers.get("x-momus-token") ? " token" : ""}`);
    return h()(req, u);
  };
  const b = Bun.serve({ port: 0, fetch: record(seen.other, () => other(siteUrl)) });
  const otherUrl = `http://127.0.0.1:${b.port}`;
  const a = Bun.serve({ port: 0, fetch: record(seen.site, () => site(otherUrl)) });
  siteUrl = `http://localhost:${a.port}`;
  return { seen, url: siteUrl, other: otherUrl, stop: () => { a.stop(true); b.stop(true); } };
}

for (const engine of TEST_ENGINES) {
  const maybe = (await launchable(engine)) ? test : test.skip;
  const canLaunch = maybe === test;
  describe(`redirects with requestHeaders (${engine})`, () => {
    let browser: Awaited<ReturnType<typeof launchBrowser>>;
    beforeAll(async () => { if (canLaunch) browser = await launchBrowser(engine, "host", true); });
    afterAll(async () => { await browser?.close(); });

    async function open(url: string, headerHosts: string[], use: (page: Page) => Promise<void>) {
      const context = await newContext(browser, 800);
      try {
        const page = await context.newPage();
        await routeRequests(page, url, { headers: TOKEN, headerHosts });
        await use(page);
      } finally { await context.close(); }
    }
    const go = (page: Page, url: string) => navigate(page, url, { waitUntil: "load", timeout: 5000 });

    maybe("an asset redirected to another host is refused, and the host never contacted", async () => {
      const w = world((other) => (_, u) => u.pathname === "/" ? html('<img src="/a.png" width="10" height="10">') : to(`${other}/a.png`));
      try {
        const res = await capture(browser, `${w.url}/`, 800, STAB, false, TOKEN);
        expect(res.ok && res.unloadedImages?.length).toBe(1);
        expect(w.seen.site).toContain("GET /a.png token");
        expect(w.seen.other).toEqual([]);
      } finally { w.stop(); }
    });

    maybe("an asset redirected to a listed host is followed with the headers", async () => {
      const w = world((other) => (_, u) => u.pathname === "/" ? html('<img src="/a.png" width="10" height="10">') : to(`${other}/a.png`));
      try {
        const res = await capture(browser, `${w.url}/`, 800, STAB, false, TOKEN, { requestHeadersHosts: ["127.0.0.1"] });
        expect(res.ok && (res.unloadedImages ?? [])).toEqual([]);
        expect(w.seen.other).toEqual(["GET /a.png token"]);
      } finally { w.stop(); }
    });

    maybe("a listed host can't pass the headers on to an unlisted one", async () => {
      const hits: (string | null)[] = [];
      const third = Bun.serve({ port: 0, hostname: "127.0.0.2", fetch: (r) => { hits.push(r.headers.get("x-momus-token")); return new Response(PIXEL); } });
      const w = world((other) => () => html(`<img src="${other}/a.png">`), () => () => to(`http://127.0.0.2:${third.port}/a.png`));
      try {
        await capture(browser, `${w.url}/`, 800, STAB, false, TOKEN, { requestHeadersHosts: ["127.0.0.1"] });
        expect(w.seen.other.every((s) => s === "GET /a.png token") && w.seen.other.length > 0).toBe(true);
        expect(hits).toEqual([]);
      } finally { w.stop(); third.stop(true); }
    });

    maybe("a page that redirects to another host is an error naming it, without the URL's secrets", async () => {
      const w = world((other) => () => to(`${other}/login?state=s3cret`));
      try {
        const res = await capture(browser, `${w.url}/`, 800, STAB, false, TOKEN);
        const error = res.ok ? "" : res.error;
        expect(error).toContain(`redirects to ${w.other}`);
        expect(error).toContain("requestHeadersHosts");
        expect(error).not.toMatch(/s3cret|t0ken/);
        expect(w.seen.other).toEqual([]);
      } finally { w.stop(); }
    });

    maybe("a page redirected on its own site ends at the new URL, with cookies and headers", async () => {
      const w = world(() => (req, u) => {
        if (u.pathname === "/old") return to("/mid", 301, { "set-cookie": "seen=1; Path=/" });
        if (u.pathname === "/mid") return to("/new/page?x=1");
        if (u.pathname === "/new/page") return html(`<p>${req.headers.get("cookie")}</p><img src="rel.png">`);
        return new Response(PIXEL, { headers: { "content-type": "image/png" } });
      });
      try {
        await open(w.url, [], async (page) => {
          const res = await go(page, `${w.url}/old#part`);
          expect(res?.status()).toBe(200);
          expect(page.url()).toBe(`${w.url}/new/page?x=1#part`);
          expect(await page.textContent("p")).toBe("seen=1");
        });
        expect(w.seen.site).toEqual(["GET /old token", "GET /mid token", "GET /new/page token", "GET /new/rel.png token"]);
      } finally { w.stop(); }
    });

    maybe("a redirect loop ends in an error", async () => {
      const w = world(() => () => to("/"));
      try {
        const res = await capture(browser, `${w.url}/`, 800, STAB, false, TOKEN);
        expect(res.ok ? "" : res.error).toContain("too many redirects");
      } finally { w.stop(); }
    });

    maybe("a redirected HTTP error is still that error", async () => {
      const w = world(() => (_, u) => u.pathname === "/" ? to("/gone") : new Response("no", { status: 404 }));
      try {
        const res = await capture(browser, `${w.url}/`, 800, STAB, false, TOKEN);
        expect(res.ok ? "" : res.error).toContain("HTTP 404");
      } finally { w.stop(); }
    });

    maybe("a stylesheet redirected on its own site resolves its URLs from where it ended up", async () => {
      const w = world(() => (_, u) => {
        if (u.pathname === "/") return html('<link rel="stylesheet" href="/s.css"><p>x</p>');
        if (u.pathname === "/s.css") return to("/v2/s.css");
        if (u.pathname === "/v2/s.css") return new Response("p { color: rgb(1, 2, 3); background: url(bg.png) }", { headers: { "content-type": "text/css" } });
        return new Response(PIXEL, { headers: { "content-type": "image/png" } });
      });
      try {
        await open(w.url, [], async (page) => {
          await go(page, `${w.url}/`);
          expect(await page.evaluate(() => getComputedStyle(document.querySelector("p")!).color)).toBe("rgb(1, 2, 3)");
        });
        expect(w.seen.site).toContain("GET /v2/bg.png token");
      } finally { w.stop(); }
    });

    maybe("a login form's redirect is followed as a GET, and an iframe's too", async () => {
      const w = world(() => async (req, u) => {
        if (u.pathname === "/login" && req.method === "POST") return to((await req.text()) === "user=me" ? "/home" : "/bad", 303, { "set-cookie": "sid=1; Path=/" });
        if (u.pathname === "/login") return html('<form method="post"><input name="user" value="me"><button>in</button></form>');
        if (u.pathname === "/home") return html(`<p>${req.headers.get("cookie")}</p><iframe src="/frame"></iframe>`);
        if (u.pathname === "/frame") return to("/inner");
        return html("<b>inner</b>");
      });
      try {
        await open(w.url, [], async (page) => {
          await go(page, `${w.url}/login`);
          await page.click("button");
          await page.waitForURL("**/home", { timeout: 5000 });
          expect(await page.textContent("p")).toBe("sid=1");
          await page.frameLocator("iframe").locator("b").waitFor({ timeout: 5000 });
        });
        expect(w.seen.site).toContain("POST /login token");
        expect(w.seen.site).toContain("GET /inner token");
      } finally { w.stop(); }
    });

    maybe("a connection error doesn't put the headers in the message", async () => {
      const gone = Bun.serve({ port: 0, fetch: () => new Response() });
      const url = `http://localhost:${gone.port}/`;
      await gone.stop(true);
      const res = await capture(browser, url, 800, STAB, false, TOKEN);
      expect(res.ok ? "" : res.error).toContain(url);
      expect(res.ok ? "" : res.error).not.toMatch(/t0ken/);
    });

    maybe("a request still open when the context closes fails nothing", async () => {
      const w = world(() => (_, u) => u.pathname === "/"
        ? html('<p>x</p><script>fetch("/never")</script>')
        : new Promise<Response>(() => {}));
      try {
        const res = await capture(browser, `${w.url}/`, 800, { ...STAB, timeoutMs: 1500 }, false, TOKEN);
        expect(res.ok).toBe(true);
        expect(w.seen.site).toContain("GET /never token");
      } finally { w.stop(); }
    });

    maybe("an internal page still loads assets from another internal host", async () => {
      const w = world((other) => () => html(`<img src="${other}/a.png" width="10" height="10">`));
      try {
        const res = await capture(browser, `${w.url}/`, 800, STAB, false, TOKEN);
        expect(res.ok && (res.unloadedImages ?? [])).toEqual([]);
        expect(w.seen.other).toEqual(["GET /a.png"]);
      } finally { w.stop(); }
    });
  });
}
