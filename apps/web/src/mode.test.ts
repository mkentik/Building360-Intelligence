import { describe, expect, it } from "vitest";
import { resolveMode } from "./mode";

describe("resolveMode fails closed", () => {
  it("accepts demo, and treats unset as demo", () => {
    expect(resolveMode("demo")).toEqual({ ok: true, mode: "demo" });
    expect(resolveMode(undefined)).toEqual({ ok: true, mode: "demo" });
  });
  it.each(["production", "prod", "Demo", " demo", "staging", "true"])("refuses %j", (v) => {
    expect(resolveMode(v).ok).toBe(false);
  });
});
