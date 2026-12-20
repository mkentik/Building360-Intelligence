import { describe, expect, it } from "vitest";
import { formatDate, formatMinor } from "./money";

const norm = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");

describe("formatMinor (display only, exact)", () => {
  it("formats cents without float error in en and el", () => {
    expect(norm(formatMinor(858, "en-IE"))).toBe("€8.58");
    expect(norm(formatMinor(857, "el-GR"))).toBe("8,57 €");
    expect(norm(formatMinor(6000, "en-IE"))).toBe("€60.00");
  });
  it("handles 1 cent, zero, negative and large safe values exactly", () => {
    expect(norm(formatMinor(1, "en-IE"))).toBe("€0.01");
    expect(norm(formatMinor(0, "en-IE"))).toBe("€0.00");
    expect(norm(formatMinor(-8500, "en-IE"))).toBe("-€85.00");
    expect(norm(formatMinor(Number.MAX_SAFE_INTEGER, "en-IE"))).toBe("€90,071,992,547,409.91");
  });
  it("rejects floats, NaN and unsafe integers", () => {
    for (const bad of [1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => formatMinor(bad, "en-IE")).toThrow(RangeError);
    }
  });
});

describe("formatDate", () => {
  it("does not shift the calendar day in Europe/Athens", () => {
    expect(norm(formatDate("2028-01-01", "en-IE", "Europe/Athens"))).toBe("1 Jan 2028");
  });
});
