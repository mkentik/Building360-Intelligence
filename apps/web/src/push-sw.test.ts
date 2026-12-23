import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

type Handler = (e: unknown) => void;
/** The real worker file with a synthetic browser around it. `show` lets a test decide when a notification is ready. */
const start = (show: () => Promise<void>) => {
  const on: Record<string, Handler> = {}; const log: string[] = []; const list: Array<{ tag: string; close: () => void }> = [];
  const self = {
    addEventListener: (t: string, h: Handler) => { on[t] = h; },
    registration: {
      showNotification: async (_: string, o: { tag: string }) => { log.push(`show ${o.tag}`); await show(); list.push({ tag: o.tag, close: () => { log.push(`close ${o.tag}`); } }); log.push(`ready ${o.tag}`); },
      getNotifications: () => { log.push("read"); return Promise.resolve([...list]); },
    },
  };
   
  new Function("self", readFileSync("src/push-sw.js", "utf8"))(self);
  const send = (type: string, e: object) => { const waits: Promise<unknown>[] = []; on[type]?.({ ...e, waitUntil: (p: Promise<unknown>) => waits.push(p) }); return Promise.all(waits); };
  return { log, push: (tag: string) => send("push", { data: { json: () => ({ title: "t", tag }) } }), tidy: (keep: unknown) => { const answer = vi.fn(); return send("message", { data: { b360tidy: keep }, ports: [{ postMessage: answer }] }).then(() => answer); } };
};

describe("the push part of the service worker", () => {
  it("does not read the list while a notification is being shown", async () => {
    let ready = (): void => undefined;
    const w = start(() => new Promise((r) => { ready = r; }));
    const shown = w.push("n7"); const tidied = w.tidy([7]);
    await new Promise((r) => setTimeout(r, 20));
    expect(w.log).toEqual(["show n7"]);
    ready(); await shown; expect(await tidied).toHaveBeenCalledWith("done");
    expect(w.log).toEqual(["show n7", "ready n7", "read"]);
  });
  it("closes what was read, keeps the rest, and ignores other messages", async () => {
    const w = start(() => Promise.resolve());
    await w.push("n1"); await w.push("n2"); await w.push("other");
    await w.tidy([2]);
    expect(w.log.filter((x) => x.startsWith("close"))).toEqual(["close n1"]);
    expect(await w.tidy("all")).not.toHaveBeenCalled();
  });
  it("a job that hangs or fails does not stop the next notification", async () => {
    let n = 0;
    const w = start(() => (++n === 1 ? new Promise(() => undefined) : n === 2 ? Promise.reject(new Error("no")) : Promise.resolve()));
    void w.push("n1"); await w.push("n2").catch(() => undefined); await w.push("n3");
    expect(w.log).toEqual(["show n1", "show n2", "show n3", "ready n3"]);
  });
});
