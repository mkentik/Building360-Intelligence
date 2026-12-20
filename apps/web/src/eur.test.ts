import { describe, expect, it } from "vitest";
import { parseEuroToMinor } from "./eur";

describe("parseEuroToMinor", () => {
  it.each([["60", 6000], ["8.57", 857], ["8,58", 858], ["1234.57", 123457], ["0.10", 10], ["12.5", 1250], [" 100 ", 10000]])("accepts %s", (i, o) => {
    expect(parseEuroToMinor(i as string)).toBe(o);
  });
  it.each(["", "abc", "-5", "0", "0.00", "1.234,57", "1,234.57", "12.345", "1e3", "12 .5", "1234567890", "٣"])("rejects %s", (i) => {
    expect(parseEuroToMinor(i)).toBeNull();
  });
  it("0.1 + 0.2 style float traps do not occur", () => {
    expect(parseEuroToMinor("0.29")).toBe(29);
    expect(parseEuroToMinor("1.15")).toBe(115);
  });
});
