import { test, expect } from "bun:test";
import { headerScope, redirectTarget, refusal } from "../src/header-scope";

const gets = (site: string, target: string, hosts: string[] = []) => headerScope(site, hosts)(new URL(target));

test("the site's own origin and listed hosts get the headers, nothing else", () => {
  expect(gets("https://x.example/a", "https://x.example/b")).toBe(true);
  expect(gets("https://x.example", "https://cdn.example/b")).toBe(false);
  expect(gets("https://x.example", "https://cdn.example/b", ["cdn.example"])).toBe(true);
  expect(gets("https://x.example", "https://x.example:8443/b")).toBe(false);
});

test("an HTTP site's own host gets them over HTTPS; an HTTPS site's never over HTTP", () => {
  expect(gets("http://x.example", "https://x.example/b")).toBe(true);
  expect(gets("http://x.example", "https://www.x.example/b")).toBe(false);
  expect(gets("https://x.example", "http://x.example/b", ["x.example"])).toBe(false);
});

test("other schemes never get them", () => {
  expect(gets("http://x.example", "ftp://x.example/b", ["x.example"])).toBe(false);
  expect(gets("http://x.example", "data:text/plain,x")).toBe(false);
});

test("redirectTarget resolves the location and carries the fragment over", () => {
  expect(redirectTarget(302, "../b", "https://x.example/a/c/d#f")?.href).toBe("https://x.example/a/b#f");
  expect(redirectTarget(302, "/b#g", "https://x.example/a#f")?.href).toBe("https://x.example/b#g");
  expect(redirectTarget(304, "/b", "https://x.example/a")).toBeNull();
  expect(redirectTarget(302, null, "https://x.example/a")).toBeNull();
});

test("refusal names the origin and leaves out the rest of the URL", () => {
  const text = refusal(new URL("https://user:pw@login.example/cb?state=s3cret"));
  expect(text).toContain("https://login.example,");
  expect(text).not.toMatch(/s3cret|pw/);
});
