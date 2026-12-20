// src/capture/route.ts
import type { APIResponse, Page, Request, Response, Route } from "playwright-core";
import { headerScope, hostMatches, MAX_REDIRECTS, redirectTarget, refusal } from "../header-scope";

export interface RouteOptions {
  /** `requestHeaders`: sent to the page's own origin and to `headerHosts`. */
  headers?: Record<string, string>;
  /** `requestHeadersHosts`: other hosts that get `headers` (ADR-0050). */
  headerHosts?: readonly string[];
  /** `stabilize.blockHosts`: requests to these are aborted. */
  blockHosts?: readonly string[];
}

/** The `navigate` call in progress on a page: what it asked for, and what the
 * route handler found there. */
interface Navigation { url: string; next?: string; error?: string }
const navigations = new WeakMap<Page, Navigation>();

const withoutHash = (url: string) => url.split("#")[0]!;

/** One request handler for everything momus does to the page's traffic. A
 * single handler, rather than one per concern, so their order is explicit:
 * a blocked request is aborted before any header is added to it.
 *
 * Auth headers (e.g. CF-Access tokens) go to the page's own origin, and to
 * other hosts only when they're listed (`headerScope`). Sending them to every
 * cross-origin request triggers CORS preflights on font CDNs that don't expect
 * custom headers, silently blocking web font downloads.
 *
 * A request that gets them isn't continued but fetched from here, one hop at a
 * time: Playwright repeats the headers `route.continue` was given on every
 * redirect that follows, to any host, without asking again. A redirect to a
 * host that doesn't get the headers is refused (ADR-0056). */
export async function routeRequests(page: Page, url: string, opts: RouteOptions): Promise<void> {
  const headers = opts.headers && Object.keys(opts.headers).length > 0 ? opts.headers : undefined;
  const blockHosts = opts.blockHosts ?? [];
  if (!headers && blockHosts.length === 0) return;
  const getsHeaders = headerScope(url, opts.headerHosts);
  const isBlocked = (target: URL) => hostMatches(target.hostname, blockHosts);
  await page.route("**/*", async (route, request) => {
    const target = new URL(request.url());
    if (isBlocked(target)) return route.abort("blockedbyclient");
    if (!headers || !getsHeaders(target)) return route.continue();
    const nav = navigations.get(page);
    const opening = nav && request.isNavigationRequest() &&
      withoutHash(nav.url) === withoutHash(request.url())
      ? nav : undefined;
    try {
      await fetchByHop(page, route, request, { headers, getsHeaders, isBlocked }, opening);
    } catch (err) {
      // First line only: the call log below it lists the request's headers.
      if (opening) opening.error = reason(err);
      // The page may be gone already, which is no reason to fail anything.
      await route.abort("failed").catch(() => {});
    }
  });
}

interface Scope {
  headers: Record<string, string>;
  getsHeaders: (target: URL) => boolean;
  isBlocked: (target: URL) => boolean;
}

/** Send `request` with the headers and redirects off, and answer it with the
 * response. A redirect is followed only to a URL that gets the headers too. */
async function fetchByHop(page: Page, route: Route, request: Request, scope: Scope, opening?: Navigation): Promise<void> {
  let url = opening?.url ?? request.url();
  let method = request.method();
  let data = request.postDataBuffer() ?? undefined;
  // The context's cookie jar fills in the cookies for each hop's own host.
  let base = omit(request.headers(), ["cookie"]);
  const send = (first: boolean): Promise<APIResponse> => {
    const headers = { ...base, ...scope.headers };
    // No timeout of its own: like any request, it lasts as long as the page waits.
    const opts = { headers, maxRedirects: 0, timeout: 0, maxRetries: method === "GET" ? 1 : 0 };
    return first ? route.fetch(opts) : page.context().request.fetch(url, { ...opts, method, data });
  };

  let response = await send(true);
  for (let hop = 0; ; hop++) {
    const next = redirectTarget(response.status(), response.headers()["location"], url);
    if (!next) return route.fulfill({ response });
    if (scope.isBlocked(next)) return route.abort("blockedbyclient");
    if (!scope.getsHeaders(next)) throw new Error(refusal(next));

    const keepsBody = response.status() >= 307 && method !== "GET" && method !== "HEAD";
    if (request.isNavigationRequest() && !keepsBody) {
      // The document's URL has to change, so the browser does the next hop, as
      // a navigation of its own that comes back through the handler.
      if (opening) {
        opening.next = next.href;
        return route.abort("aborted");
      }
      return route.fulfill({
        contentType: "text/html",
        body: `<script>location.replace(${JSON.stringify(next.href).replace(/</g, "\\u003c")})</script>`,
      });
    }
    // A stylesheet's relative URLs resolve against where it ended up.
    if (request.resourceType() === "stylesheet") {
      return route.fulfill({ contentType: "text/css", body: `@import url(${JSON.stringify(next.href)});` });
    }
    if (hop >= MAX_REDIRECTS) return route.abort("failed");

    // As browsers do: a page's own Authorization stays with its origin, and a
    // redirect that isn't 307 or 308 turns a POST into a GET.
    if (next.origin !== new URL(url).origin) base = omit(base, ["authorization"]);
    if (!keepsBody && method !== "HEAD") {
      method = "GET";
      data = undefined;
      base = omit(base, ["content-length", "content-type"]);
    }
    url = next.href;
    await response.dispose();
    response = await send(false);
  }
}

/** `page.goto`, following the redirects `routeRequests` hands back. `timeout`
 * covers all of them. */
export async function navigate(page: Page, url: string,
  opts: { waitUntil: "load" | "domcontentloaded"; timeout: number }): Promise<Response | null> {
  const deadline = Date.now() + opts.timeout;
  const nav: Navigation = { url };
  navigations.set(page, nav);
  try {
    for (let hop = 0; ; hop++) {
      try {
        // Never 0, which Playwright reads as no timeout.
        return await page.goto(nav.url, { ...opts, timeout: Math.max(1, deadline - Date.now()) });
      } catch (err) {
        if (nav.error) throw new Error(`${nav.url}: ${nav.error}`);
        if (!nav.next) throw err;
        if (hop >= MAX_REDIRECTS) throw new Error(`too many redirects at ${nav.url}`);
        nav.url = nav.next;
        nav.next = undefined;
      }
    }
  } finally {
    navigations.delete(page);
  }
}

function omit(headers: Record<string, string>, names: string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([k]) => !names.includes(k.toLowerCase())));
}

/** "connect ECONNREFUSED 127.0.0.1:80" from "route.fetch: connect … \nCall log: …". */
function reason(err: unknown): string {
  const line = (err instanceof Error ? err.message : String(err)).split("\n")[0]!;
  return line.replace(/^[\w.]+: /, "").trim();
}
