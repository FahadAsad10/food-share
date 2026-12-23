import { describe, expect, it } from "vitest";
import * as geo from "../src/geo";
import { clean } from "../src/posts";
import { ANCONA, good } from "./helpers";

describe("geo", () => {
  it("matches the geohash spec's example", () => expect(geo.encode(57.64911, 10.40744, 11)).toBe("u4pruydqqvj"));
  it("returns nine cells around a point", () => {
    const cells = geo.around(ANCONA[0], ANCONA[1]);
    expect(cells).toHaveLength(9);
    expect(cells).toContain(geo.encode(ANCONA[0], ANCONA[1]));
  });
  it("measures distance", () => {
    const km = geo.kmBetween(43.6073, 13.4978, 43.617, 13.523);
    expect(km).toBeGreaterThan(1.8);
    expect(km).toBeLessThan(2.6);
  });
  it("blurs to about a kilometre", () => expect(geo.blur(43.615812)).toBe(43.62));
  it("checks locations", () => {
    expect(geo.valid("43.6", "13.5")).toEqual([43.6, 13.5]);
    expect(() => geo.valid("north", 1)).toThrow();
    expect(() => geo.valid(91, 0)).toThrow();
    expect(() => geo.valid(null, 0)).toThrow();
  });
});

describe("posts", () => {
  it("accepts a normal post", () => {
    const p = clean(good(), new Date());
    expect(p.portions).toBe(3);
    expect(p.tags).toEqual(["vegetarian"]);
    expect(p.until).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/);
  });
  const now = Date.now();
  it.each([
    { title: "" },
    { portions: 0 },
    { portions: 99 },
    { tags: ["poison"] },
    { until: "tomorrow" },
    { until: "2027-01-01T10:00" },
    { until: new Date(now + 5 * 60_000).toISOString() },
    { until: new Date(now + 5 * 86_400_000).toISOString() },
  ])("rejects %o", (over) => expect(() => clean(good(over), new Date())).toThrow());
});
