import { describe, expect, it } from "vitest";
import { Outbox, backoffMs, canRetryLater, mergeMessages, parseLink, receiptOf, type ConnectMessage } from "./connect";
import { scanUpload } from "./documents";

const msg = (id: number, over: Partial<ConnectMessage> = {}): ConnectMessage => ({ id, channel: "c", author: "a", authorRole: "owner", authorName: null, at: "", key: null, hidden: false, body: `m${id}`, attachments: [], ...over });
const q = (key: string) => ({ key, channel: "c", body: "x", files: [], at: "2027-01-01T00:00:00Z" });
const ORG = "0cc95c58-1f35-4f74-a796-db2da4fbf6c8";

describe("Connect outbox", () => {
  it("survives a restart, keeps the order and never adds a key twice", () => {
    let disk: string | null = null;
    const a = new Outbox((x) => { disk = x; });
    a.add(q("1")); a.add(q("2")); a.add(q("1"));
    const b = new Outbox((x) => { disk = x; }, disk);
    expect(b.list().map((x) => x.key)).toEqual(["1", "2"]);
    b.done("1"); b.done("2");
    expect(disk).toBeNull();
  });
  it("skips a refused message until the writer tries again", () => {
    const o = new Outbox(() => undefined);
    o.add(q("1")); o.add(q("2")); o.refuse("1", "BLOCKED");
    expect(o.next()?.key).toBe("2");
    expect(o.list()[0]).toMatchObject({ state: "refused", code: "BLOCKED" });
    o.again("1");
    expect(o.next()).toMatchObject({ key: "1", state: "waiting" });
    expect(o.next()).not.toHaveProperty("code");
  });
  it("drops a damaged queue, has a limit, and waits longer after each failure", () => {
    expect(new Outbox(() => undefined, "{broken").list()).toEqual([]);
    expect(new Outbox(() => undefined, '[{"key":1}]').list()).toEqual([]);
    const o = new Outbox(() => undefined);
    for (let i = 0; i < 200; i++) o.add(q(String(i)));
    expect(() => o.add(q("x"))).toThrow("OUTBOX_FULL");
    expect([1, 2, 3, 9].map(backoffMs)).toEqual([2000, 4000, 8000, 60000]);
    expect(canRetryLater("UNAVAILABLE")).toBe(true);
    expect(canRetryLater("BLOCKED")).toBe(false);
  });
});
describe("Connect lists and receipts", () => {
  it("merges without duplicates and takes the newer copy", () => {
    const r = mergeMessages([msg(1), msg(3)], [msg(2), msg(3, { hidden: true, body: "" })]);
    expect(r.map((x) => x.id)).toEqual([1, 2, 3]);
    expect(r[2]?.hidden).toBe(true);
  });
  it("shows sent, delivered and read, and only a number for the building", () => {
    const c = (read: number, delivered: number) => ({ readers: null, members: [{ userId: "me", read: 9, delivered: 9 }, { userId: "x", read, delivered }, { userId: "y", read: 9, delivered: 9 }] });
    expect(receiptOf(c(0, 0), "me", 5)).toEqual({ state: "sent", read: 1, of: 2 });
    expect(receiptOf(c(0, 5), "me", 5).state).toBe("delivered");
    expect(receiptOf(c(5, 5), "me", 5)).toEqual({ state: "read", read: 2, of: 2 });
    expect(receiptOf({ members: [], readers: null }, "me", 5).state).toBe("sent");
    expect(receiptOf({ members: [], readers: [4, 5, 6] }, "me", 5)).toEqual({ state: "read", read: 2, of: null });
  });
});
describe("Connect deep links", () => {
  it("reads a link of a notification", () => {
    expect(parseLink(`https://x/#go?kind=message&org=${ORG}&building=b1&n=7&channel=${ORG}&message=9`)).toEqual({ kind: "message", org: ORG, building: "b1", n: 7, channel: ORG, message: 9 });
    expect(parseLink(`#go?kind=message&org=${ORG}&building=b1&thread=`)).toMatchObject({ thread: "" });
  });
  it("refuses anything else", () => {
    for (const h of ["", "#go", "#go?kind=pay&org=x&building=b", `#go?kind=vote&org=${ORG}&building=../x`, `#go?kind=vote&org=1&building=b`, `#go?kind=vote&org=${ORG}&building=b&x=${"y".repeat(1000)}`]) expect(parseLink(h)).toBeNull();
    expect(parseLink(`#go?kind=vote&org=${ORG}&building=b&channel=javascript:1&n=-1&thread=<b>`)).toEqual({ kind: "vote", org: ORG, building: "b" });
  });
});
it("a WebP upload must really be WebP", () => {
  expect(scanUpload("image/webp", new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])).ok).toBe(true);
  expect(scanUpload("image/webp", new Uint8Array(12)).ok).toBe(false);
});
