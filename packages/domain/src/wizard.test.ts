import { describe, expect, it } from "vitest";
import { checkSetupRows, emptyDraft, parseDraft, previewBulkUnits, upgradeToAdvanced } from "./wizard";

describe("setup wizard helpers", () => {
  it("eight houses A1 to A8 get 125 thousandths each and add up to 1000", () => {
    const r = previewBulkUnits({ prefix: "A", count: 8 });
    expect(r.map((x) => x.code)).toEqual(["A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8"]);
    expect(r.every((x) => x.mil === 125)).toBe(true);
  });
  it("three units: the first takes the remainder (334, 333, 333), still 1000", () => {
    const r = previewBulkUnits({ prefix: "B", count: 3 });
    expect(r.map((x) => x.mil)).toEqual([334, 333, 333]);
    expect(checkSetupRows(r).milTotal).toBe(1000);
  });
  it("refuses a bad prefix, count and start", () => {
    expect(() => previewBulkUnits({ prefix: "A-B!", count: 3 })).toThrowError(expect.objectContaining({ code: "INVALID_PREFIX" }));
    expect(() => previewBulkUnits({ prefix: "A", count: 0 })).toThrowError(expect.objectContaining({ code: "INVALID_COUNT" }));
    expect(() => previewBulkUnits({ prefix: "A", count: 201 })).toThrow();
    expect(() => previewBulkUnits({ prefix: "A", count: 2, start: -1 })).toThrow();
  });
  it("detects duplicates ignoring case, bad shares and an empty list", () => {
    expect(checkSetupRows([]).problems).toContain("NO_UNITS");
    const c = checkSetupRows([{ code: "A1", ownerLabel: "x", mil: 100 }, { code: "a1", ownerLabel: "y", mil: 0 }]);
    expect(c.ok).toBe(false);
    expect(c.problems).toEqual(expect.arrayContaining(["DUPLICATE:a1", "BAD_MIL:a1"]));
  });
  it("accepts Greek letters, and a Greek Α1 is a duplicate of a Latin A1", () => {
    expect(checkSetupRows(previewBulkUnits({ prefix: "Δ", count: 2 })).ok).toBe(true);
    const row = (code: string) => ({ code, ownerLabel: code, mil: 500 });
    expect(checkSetupRows([row("A1"), row("\u03911")]).problems).toEqual(["DUPLICATE:\u03911"]);
  });
  it("a draft survives a round trip; damaged or hostile values give null", () => {
    const d = { ...emptyDraft(), rows: previewBulkUnits({ prefix: "A", count: 2 }) };
    expect(parseDraft(JSON.stringify(d))).toEqual(d);
    expect(parseDraft("{")).toBeNull();
    expect(parseDraft(null)).toBeNull();
    expect(parseDraft(JSON.stringify({ ...d, version: 2 }))).toBeNull();
    expect(parseDraft(JSON.stringify({ ...d, rows: [{ code: 1, ownerLabel: "x", mil: 1 }] }))).toBeNull();
    expect(parseDraft(JSON.stringify({ ...d, mode: "other" }))).toBeNull();
    expect(parseDraft("x".repeat(300000))).toBeNull();
  });
  it("upgrading to advanced keeps the same rows (no duplicates)", () => {
    const d = { ...emptyDraft(), rows: previewBulkUnits({ prefix: "A", count: 4 }) };
    const u = upgradeToAdvanced(d);
    expect(u.mode).toBe("advanced");
    expect(u.rows).toEqual(d.rows);
  });
});
