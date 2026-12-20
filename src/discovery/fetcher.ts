// src/discovery/fetcher.ts
import { headerScope, MAX_REDIRECTS, redirectTarget, refusal } from "../header-scope";
import type { Fetcher } from "./sitemap";

/** Build the real HTTP fetcher used for discovery. When `insecure`, invalid or
 * self-signed TLS certificates are accepted (Bun's per-request
 * `tls.rejectUnauthorized: false`). `headers` are extra HTTP headers (e.g. a
 * Cloudflare Access service token), sent to the URLs `getsHeaders` accepts; by
 * default, those on the origin first asked for. `fetch` would repeat them on
 * every redirect, to any host, so redirects are followed here, and only to a URL
 * that gets them too (ADR-0056). Any other counts as a page that didn't load,
 * as one link that leaves the site shouldn't end a crawl.
 * `fetchImpl` is injectable for tests. */
export function makeFetcher(
  insecure: boolean,
  headers?: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
  getsHeaders?: (target: URL) => boolean,
): Fetcher {
  return async (url: string) => {
    const opts: RequestInit & { tls?: { rejectUnauthorized: boolean } } = {};
    if (insecure) opts.tls = { rejectUnauthorized: false };
    if (!headers || Object.keys(headers).length === 0) {
      return result(await fetchImpl(url, insecure ? opts : undefined));
    }
    const allowed = getsHeaders ?? headerScope(url);
    if (!allowed(new URL(url))) return result(await fetchImpl(url, insecure ? opts : undefined));
    for (let hop = 0; ; hop++) {
      const r = await fetchImpl(url, { ...opts, redirect: "manual", headers });
      const next = redirectTarget(r.status, r.headers.get("location"), url);
      if (!next) return result(r);
      await r.body?.cancel();
      if (!allowed(next)) {
        console.warn(`discovery: ${url} ${refusal(next)}`);
        return { ok: false, status: r.status, text: async () => "" };
      }
      if (hop >= MAX_REDIRECTS) throw new Error(`too many redirects at ${url}`);
      url = next.href;
    }
  };
}

const result = (r: Response) => ({ ok: r.ok, status: r.status, text: () => r.text() });
