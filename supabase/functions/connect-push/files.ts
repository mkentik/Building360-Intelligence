/** Quarantine worker: reads stored files, checks their content and reports the verdict. Deletes files that the database released for deletion. */
import { inspectFile } from "./inspect.ts";
export interface Waiting { id: string; path: string; mime: string; bytes: number; sha256: string }
export interface Store { get(path: string): Promise<Uint8Array | null>; remove(paths: string[]): Promise<void> }
export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/** Checks one file by id, or the oldest waiting files. When reading fails, no verdict is given: the file stays closed and is tried again. */
export async function scan(rpc: Rpc, store: Store, id: string | null): Promise<number> {
  const jobs = await rpc("connect_scan_next", id ? { p_id: id } : {}) as Waiting[];
  for (const j of jobs) {
    const b = await store.get(j.path).catch(() => null);
    if (!b) continue;
    const sum = hex(await crypto.subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>));
    const r = b.length !== j.bytes ? { ok: false as const, reason: "CHANGED" } : await inspectFile(j.mime, b);
    await rpc("connect_scan_result", { p_id: j.id, p_sha256: sum, p_reason: r.ok ? null : r.reason });
  }
  return jobs.length;
}
export async function purge(rpc: Rpc, store: Store): Promise<number> {
  const paths = await rpc("connect_purge_next", {}) as string[];
  if (paths.length === 0) return 0;
  await store.remove(paths);
  return await rpc("connect_purge_done", { p_paths: paths }) as number;
}
