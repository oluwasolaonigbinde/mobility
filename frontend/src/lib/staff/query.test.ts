import { describe, expect, it } from "vitest";
import { hrefWith, noMatch, offsetOf, oneOf, searchOf } from "./query";

describe("list address values", () => {
  it("reads only whole, positive offsets", () => {
    expect(offsetOf("50")).toBe(50);
    expect(offsetOf("12.7")).toBe(12);
    expect(offsetOf("-3")).toBe(0);
    expect(offsetOf("x")).toBe(0);
    expect(offsetOf(undefined)).toBe(0);
  });

  it("trims a search and drops an empty one", () => {
    expect(searchOf("  Ada ")).toBe("Ada");
    expect(searchOf("   ")).toBeUndefined();
    expect(searchOf("x".repeat(200))).toHaveLength(120);
  });

  it("quotes the words that found nothing", () => {
    expect(noMatch("zzz")).toBe('No match for "zzz".');
  });

  it("keeps only the values that are set", () => {
    expect(hrefWith("/a", {})).toBe("/a");
    expect(hrefWith("/a", { tab: "paid", q: "", offset: 0, month: undefined })).toBe("/a?tab=paid");
    expect(hrefWith("/a", { offset: 25, q: "Ada Obi" })).toBe("/a?offset=25&q=Ada+Obi");
  });

  it("accepts only a listed value", () => {
    expect(oneOf(["this", "last"], "last")).toBe("last");
    expect(oneOf(["this", "last"], "next")).toBeUndefined();
  });
});
