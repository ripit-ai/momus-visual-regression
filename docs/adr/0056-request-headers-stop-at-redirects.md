# ADR-0056: `requestHeaders` don't follow a redirect to a host that may not have them

**Date:** 2026-12-20 · **Status:** Accepted · **Amends:** [ADR-0050](0050-request-headers-hosts.md) (header scoping, and how discovery sends headers), [ADR-0044](0044-block-hosts.md) (the route handler)

## Context

`requestHeaders` usually hold an access token. During capture they were scoped
to the page's own origin and `requestHeadersHosts` by passing them to
Playwright's `route.continue({ headers })`. Playwright repeats those headers on
every redirect that follows, to any host, without calling the handler again.
So a page or asset that redirected to a login, storage or tracking host sent
that host the token, in all three engines. Discovery had the same leak: `fetch`
repeats custom headers on redirects too, and `makeFetcher` also sent them to a
child sitemap on another host (GHSA-69f4-f9jg-g6jq).

## Decision

A request that carries `requestHeaders` follows a redirect only to a URL that
would get them itself. Any other redirect is refused, and that host is never
contacted.

- **One rule, `headerScope`** in `src/header-scope.ts`, for capture, setup and
  discovery: the site's origin, and the listed hosts as in ADR-0050. An HTTP
  site's own host also counts over HTTPS, since such a site usually redirects
  there.
- **momus fetches these requests itself**, with redirects off, and answers the
  browser with the response. That is the only way to see a redirect before it
  is followed that works in Chromium, Firefox and WebKit.
- **The browser still does page redirects.** The document's URL has to change,
  so `navigate` goes to each new URL in turn; a redirected form or iframe gets
  a one-line page that does. A redirected stylesheet is answered with an
  `@import`, so its relative URLs resolve from where it ended up.
- **A refused page is an error row** that names the origin it redirected to.
  Only the origin, as the rest of the URL can hold a login token. A refused
  asset is one that didn't load. A refused page in discovery prints a warning
  and is skipped, so a link that leaves the site doesn't end a crawl.
- **Chromium's local network check is set to warn** when there are
  `requestHeaders`. Chromium takes a page momus answered for a public one, and
  would refuse every asset an internal site loads from another internal host.
- **Not gated** ([ADR-0010](0010-baseline-compatibility-gate.md)), as in
  ADR-0050.

Rejected:

- **Follow the redirect without the headers.** It keeps more sites working, but
  needs the rules for dropping and restoring headers along a chain, in code
  whose whole job is not to leak a token. It can be added later without
  breaking anyone.
- **Swap the headers for a session cookie**, which browsers already scope to a
  host. It works only for proxies that issue one. Cloudflare Access doesn't
  with strict service token authentication, which is always on for
  organizations created since 2026-10-05: every request needs the headers.
- **Upgrade Playwright.** 1.66.1 repeats the headers in the same way and has no
  option to limit them. It would also change the browser version, so every
  baseline would need re-capturing.
- **Answer with the redirect and let the browser follow it.** WebKit refuses a
  redirect as an answer.
- **Check first, then let the browser repeat the request.** It doubles every
  request, and the second answer can differ from the first.

## Consequences

- A token the auth proxy rejects is now an error. Before, momus followed the
  redirect, sent the login host the token, and captured its sign-in page as if
  it were the site.
- A site with `requestHeaders` whose base URL redirects to another host (apex
  to `www`) fails until the config uses the final URL or lists the host.
- Assets that redirect to a storage host or CDN don't load, and a login that
  goes through another host by redirect doesn't complete, unless that host is
  listed, and so receives the token.
- A response reaches the page only once it is complete, so a stream on the
  site's own origin shows nothing until it ends.
- `LOCAL_NETWORK_CHROMIUM_ARG` repeats the one feature Playwright enables
  itself. A test fails if an upgrade adds another.
