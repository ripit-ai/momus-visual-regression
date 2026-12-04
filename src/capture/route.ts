// src/capture/route.ts
import type { Page } from "playwright-core";

/** True when `hostname` is covered by one of `patterns`: an exact host, or with
 * a leading `*.`, any subdomain of it (not the bare domain, so `*.example.com`
 * can't silently cover the site itself). Patterns are validated and
 * lower-cased by the config schema; URL hostnames are already lower-case.
 * Shared by `stabilize.blockHosts` and `requestHeadersHosts`. */
export function hostMatches(hostname: string, patterns: readonly string[]): boolean {
  return patterns.some((p) =>
    p.startsWith("*.") ? hostname.endsWith(p.slice(1)) : hostname === p);
}

export interface RouteOptions {
  /** `requestHeaders`: sent to the page's own origin and to `headerHosts`. */
  headers?: Record<string, string>;
  /** `requestHeadersHosts`: other hosts that get `headers` (ADR-0050). */
  headerHosts?: readonly string[];
  /** `stabilize.blockHosts`: requests to these are aborted. */
  blockHosts?: readonly string[];
}

/** One request handler for everything momus does to the page's traffic. A
 * single handler, rather than one per concern, so their order is explicit:
 * a blocked request is aborted before any header is added to it.
 *
 * Auth headers (e.g. CF-Access tokens) go to the page's own origin, and to
 * other hosts only when they're listed. Sending them to every cross-origin
 * request triggers CORS preflights on font CDNs that don't expect custom
 * headers, silently blocking web font downloads. A listed host gets them over
 * HTTPS, or over HTTP only when the page itself is HTTP, so a token an HTTPS
 * page sends is never downgraded to cleartext. */
export async function routeRequests(page: Page, url: string, opts: RouteOptions): Promise<void> {
  const headers = opts.headers && Object.keys(opts.headers).length > 0 ? opts.headers : undefined;
  const headerHosts = opts.headerHosts ?? [];
  const blockHosts = opts.blockHosts ?? [];
  if (!headers && blockHosts.length === 0) return;
  const pageUrl = new URL(url);
  const plainPage = pageUrl.protocol === "http:";
  await page.route("**/*", (route, request) => {
    const target = new URL(request.url());
    if (hostMatches(target.hostname, blockHosts)) return route.abort("blockedbyclient");
    if (headers && (target.origin === pageUrl.origin ||
        ((target.protocol === "https:" || plainPage) && hostMatches(target.hostname, headerHosts)))) {
      return route.continue({ headers: { ...request.headers(), ...headers } });
    }
    return route.continue();
  });
}
