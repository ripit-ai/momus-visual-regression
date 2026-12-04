// tests/capture/route.test.ts
import { test, expect } from "bun:test";
import { hostMatches } from "../../src/capture/route";

test("an exact entry matches that host only", () => {
  expect(hostMatches("cdn.example.com", ["cdn.example.com"])).toBe(true);
  expect(hostMatches("www.cdn.example.com", ["cdn.example.com"])).toBe(false);
  expect(hostMatches("example.com", ["cdn.example.com"])).toBe(false);
});

test("a *. entry matches subdomains at any depth, not the bare domain", () => {
  expect(hostMatches("na-data.kameleoon.eu", ["*.kameleoon.eu"])).toBe(true);
  expect(hostMatches("a.b.kameleoon.eu", ["*.kameleoon.eu"])).toBe(true);
  expect(hostMatches("kameleoon.eu", ["*.kameleoon.eu"])).toBe(false);
});

test("a *. entry doesn't match a domain that merely ends with the same letters", () => {
  expect(hostMatches("notkameleoon.eu", ["*.kameleoon.eu"])).toBe(false);
});

test("an empty list matches nothing", () => {
  expect(hostMatches("cdn.example.com", [])).toBe(false);
});
