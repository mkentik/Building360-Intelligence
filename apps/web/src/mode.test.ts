import { describe, expect, it } from "vitest";
import { resolveMode } from "./mode";

describe("resolveMode fails closed", () => {
  it("accepts demo and production, and treats unset as demo", () => {
    expect(resolveMode("demo")).toEqual({ ok: true, mode: "demo" });
    expect(resolveMode("production")).toEqual({ ok: true, mode: "production" });
    expect(resolveMode(undefined)).toEqual({ ok: true, mode: "demo" });
  });
  it.each(["prod", "Production", "Demo", " demo", "staging", "true"])("refuses %j", (v) => {
    expect(resolveMode(v).ok).toBe(false);
  });
});
