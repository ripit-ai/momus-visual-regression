// tests/discovery/fetcher.test.ts
import { test, expect, spyOn } from "bun:test";
import { makeFetcher } from "../../src/discovery/fetcher";
import { headerScope } from "../../src/header-scope";

test("passes tls rejectUnauthorized:false when insecure", async () => {
  let seenInit: any;
  const fake = (async (_url: string, init?: any) => {
    seenInit = init;
    return new Response("body", { status: 200 });
  }) as unknown as typeof fetch;

  const f = makeFetcher(true, undefined, fake);
  const r = await f("https://x.example");

  expect(seenInit?.tls?.rejectUnauthorized).toBe(false);
  expect(r.ok).toBe(true);
  expect(r.status).toBe(200);
  expect(await r.text()).toBe("body");
});

test("passes no init when secure", async () => {
  let seenInit: any = "sentinel";
  const fake = (async (_url: string, init?: any) => {
    seenInit = init;
    return new Response("", { status: 404 });
  }) as unknown as typeof fetch;

  const f = makeFetcher(false, undefined, fake);
  const r = await f("https://x.example");

  expect(seenInit).toBeUndefined();
  expect(r.ok).toBe(false);
  expect(r.status).toBe(404);
});

test("sends provided requestHeaders on every request", async () => {
  let seenInit: any;
  const fake = (async (_url: string, init?: any) => {
    seenInit = init;
    return new Response("body", { status: 200 });
  }) as unknown as typeof fetch;

  const headers = { "CF-Access-Client-Id": "abc", "CF-Access-Client-Secret": "xyz" };
  const f = makeFetcher(false, headers, fake);
  await f("https://x.example");

  expect(seenInit?.headers).toEqual(headers);
  expect(seenInit?.tls).toBeUndefined();
});

test("omits headers (init undefined) when headers is an empty object and secure", async () => {
  let seenInit: any = "sentinel";
  const fake = (async (_url: string, init?: any) => {
    seenInit = init;
    return new Response("", { status: 200 });
  }) as unknown as typeof fetch;

  const f = makeFetcher(false, {}, fake);
  await f("https://x.example");

  expect(seenInit).toBeUndefined();
});

test("combines tls and headers when both insecure and headers are set", async () => {
  let seenInit: any;
  const fake = (async (_url: string, init?: any) => {
    seenInit = init;
    return new Response("body", { status: 200 });
  }) as unknown as typeof fetch;

  const headers = { Authorization: "Bearer token" };
  const f = makeFetcher(true, headers, fake);
  await f("https://x.example");

  expect(seenInit?.tls?.rejectUnauthorized).toBe(false);
  expect(seenInit?.headers).toEqual(headers);
});

/** Answers from `routes`, a redirect where the value is a URL, and records
 * which requests carried the headers. */
function redirecting(routes: Record<string, string>) {
  const seen: [string, boolean][] = [];
  const fake = (async (url: string, init?: any) => {
    seen.push([url, init?.headers !== undefined]);
    const r = routes[url]!;
    return r.startsWith("http") || r.startsWith("/")
      ? new Response(null, { status: 302, headers: { location: r } }) : new Response(r);
  }) as unknown as typeof fetch;
  return { seen, fake };
}

test("with headers, a redirect on the same origin is followed with them", async () => {
  const { seen, fake } = redirecting({ "https://x.example/a": "/b", "https://x.example/b": "body" });
  const r = await makeFetcher(false, { "X-Token": "t" }, fake)("https://x.example/a");
  expect(await r.text()).toBe("body");
  expect(seen).toEqual([["https://x.example/a", true], ["https://x.example/b", true]]);
});

test("with headers, a redirect to another host isn't followed and says so", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const { seen, fake } = redirecting({ "https://x.example/a": "https://other.example/b?state=s3cret" });
    const r = await makeFetcher(false, { "X-Token": "t" }, fake)("https://x.example/a");
    expect(r.ok).toBe(false);
    expect(seen).toHaveLength(1);
    expect(warn.mock.calls[0]![0]).toContain("redirects to https://other.example,");
    expect(warn.mock.calls[0]![0]).not.toContain("s3cret");
  } finally { warn.mockRestore(); }
});

test("a URL outside the scope is fetched without the headers", async () => {
  const { seen, fake } = redirecting({ "https://cdn.example/sitemap.xml": "xml", "https://listed.example/s.xml": "xml" });
  const f = makeFetcher(false, { "X-Token": "t" }, fake, headerScope("https://x.example", ["listed.example"]));
  await f("https://cdn.example/sitemap.xml");
  await f("https://listed.example/s.xml");
  expect(seen).toEqual([["https://cdn.example/sitemap.xml", false], ["https://listed.example/s.xml", true]]);
});

test("a redirect loop throws", async () => {
  const { fake } = redirecting({ "https://x.example/a": "/a" });
  await expect(makeFetcher(false, { "X-Token": "t" }, fake)("https://x.example/a")).rejects.toThrow("too many redirects");
});
