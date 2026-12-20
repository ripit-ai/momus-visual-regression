// src/header-scope.ts

/** How many redirects a request may take, as in browsers. */
export const MAX_REDIRECTS = 20;

/** True when `hostname` is covered by one of `patterns`: an exact host, or with
 * a leading `*.`, any subdomain of it (not the bare domain, so `*.example.com`
 * can't silently cover the site itself). Patterns are validated and
 * lower-cased by the config schema; URL hostnames are already lower-case.
 * Shared by `stabilize.blockHosts` and `requestHeadersHosts`. */
export function hostMatches(hostname: string, patterns: readonly string[]): boolean {
  return patterns.some((p) =>
    p.startsWith("*.") ? hostname.endsWith(p.slice(1)) : hostname === p);
}

/** Which URLs get `requestHeaders`: the site's own origin, and the hosts in
 * `requestHeadersHosts`. A listed host gets them over HTTPS, or over HTTP only
 * when the site itself is HTTP, so a token an HTTPS site is sent is never
 * downgraded to cleartext (ADR-0050). An HTTP site's own host also gets them
 * over HTTPS, where such a site usually redirects. Asked again for every
 * redirect, which can lead anywhere (ADR-0056). */
export function headerScope(site: string, hosts: readonly string[] = []): (target: URL) => boolean {
  const own = new URL(site);
  const plain = own.protocol === "http:";
  return (target) => target.origin === own.origin ||
    (plain && target.origin === `https://${own.host}`) ||
    ((target.protocol === "https:" || (target.protocol === "http:" && plain)) &&
      hostMatches(target.hostname, hosts));
}

/** Where a response redirects to, or null when it doesn't. A fragment carries
 * over unless the new URL has its own, as in browsers. */
export function redirectTarget(status: number, location: string | null | undefined, from: string): URL | null {
  if (![301, 302, 303, 307, 308].includes(status) || !location) return null;
  const next = new URL(location, from);
  if (!next.hash) next.hash = new URL(from).hash;
  return next;
}

/** Why a redirect wasn't followed. Only the origin is named: the rest of the
 * URL can hold a login token. The login case comes first, since listing a login
 * host would send it the very token it turned down. */
export function refusal(next: URL): string {
  return `redirects to ${next.origin}, which doesn't get requestHeaders, so it wasn't followed. ` +
    "If that is a login page, the headers were missing or rejected; " +
    "if it is part of the site, add it to requestHeadersHosts";
}
