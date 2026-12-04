# ADR-0050: `requestHeadersHosts` sends `requestHeaders` to listed hosts besides the page's own, and isn't gated

**Date:** 2026-12-04 · **Status:** Accepted · **Amends:** [ADR-0044](0044-block-hosts.md) (header scoping in the route handler)

## Context

During capture, `requestHeaders` go to the page's own origin only. Sending
them on every request made font CDNs reject the CORS preflight that custom
headers trigger, so web fonts silently failed to load (the comment on
`routeRequests` in `src/capture/route.ts`).

That rule breaks a site whose pages load assets from a second host behind the
same auth proxy. A Next.js front end, for example, can serve images from a
headless CMS on another subdomain, both behind Cloudflare Access with one
service token. The page gets the token and loads, but every CMS asset gets
the Access login page. Dev then shows broken images that prod doesn't, and
every page fails for a reason no one changed.

Discovery isn't affected: `makeFetcher` already sends `requestHeaders` on
every request, and it only fetches prod's own pages and sitemap.

## Decision

Top-level `requestHeadersHosts: string[]`, default `[]`, next to
`requestHeaders`. A request to a host matching an entry gets `requestHeaders`,
as the page's own origin does.

- **Opt-in per host.** Headers everywhere would bring back the font CDN
  failure for every site that only needs its own origin covered. Listing hosts
  keeps the default exactly as it was.
- **Same entry forms as `stabilize.blockHosts`:** an exact host, or `*.` and
  a domain for its subdomains (not the domain itself). One schema rule
  validates and lower-cases both, and one matcher, `hostMatches` (renamed from
  `hostBlocked`), applies both.
- **Blocking wins.** The route handler aborts a blocked host before it looks
  at headers, so a host in both lists is blocked.
- **No downgrade to cleartext.** A listed host gets the headers over HTTPS,
  or over HTTP only when the page itself is HTTP. The page-origin rule
  compares origins for the same reason, scheme included: an HTTPS page's
  token never goes out over plain HTTP because a page linked an `http://`
  asset. An HTTP page has already sent the token in clear, so its listed
  hosts may get it either way; that keeps a local dev server on
  `http://localhost` working against a CMS on HTTPS.
- **Not gated** ([ADR-0010](0010-baseline-compatibility-gate.md)), like
  `requestHeaders` itself. Headers decide whether a request is let through,
  not how a page renders. A host that needs them and doesn't get them shows up
  as images that didn't load ([ADR-0046](0046-unloaded-images-are-a-warning.md)),
  not as a capture setting that differs from the baseline's.
- **Setup too.** Setup uses the same route handler, so a login page's assets
  on a listed host load the same way.
- **Not secret.** Host names are stored in the config as written; only header
  values are redacted ([ADR-0045](0045-request-headers-are-redacted.md)).

Rejected: a host-to-headers map, so each host could get its own headers. One
auth proxy in front of several hosts, with one token, is the case that exists.
A map can be added later without breaking a list.

## Consequences

- A listed host has to accept the headers on every kind of request the page
  makes to it, including the CORS requests behind web fonts and `fetch()`. If
  it rejects them, its fonts or data fail to load the way the font CDN's did.
- The token goes to more places. Listing a host the team doesn't control sends
  it the token; the docs say to list only hosts behind the same proxy.
- Adding or removing an entry doesn't force a new baseline.
