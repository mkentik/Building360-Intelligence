import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, beforeEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";

beforeAll(async () => { if (typeof document !== "undefined") await (await import("./screens")).loadAll(); });

/** React reports mistakes such as "Cannot update a component while rendering a different component" only as console errors. Here they fail the test. */
const problems: string[] = [];
beforeEach(() => {
  problems.length = 0;
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { problems.push(a.map((x) => (x instanceof Error ? x.message : String(x))).join(" ")); });
});
afterEach(() => {
  cleanup();
  const bad = problems.filter((p) => !p.startsWith("Not implemented:")); // jsdom only: it has no layout and no navigation
  vi.mocked(console.error).mockRestore?.();
  if (bad.length > 0) throw new Error(`console.error during the test:\n${bad.join("\n").slice(0, 2000)}`);
});
