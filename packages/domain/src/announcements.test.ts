import { describe, expect, it } from "vitest";
import { Community } from "./community";
import { makeBook } from "./fixtures";

const setup = () => { const m = makeBook(); return { ...m, com: new Community(m.book) }; };
const titles = (com: Community, who: string) => com.announcements(who).map((a) => a.title);

describe("announcement drafts, audience and publish date", () => {
  it("M20-01: a draft is for staff only until it is published, and it can be changed or deleted", () => {
    const { com } = setup();
    const d = com.saveDraft("mgr", { title: "Water", body: "Draft text" });
    expect(d.status).toBe("draft");
    expect(titles(com, "own1")).toEqual([]);
    expect(() => com.confirm("own1", d.id)).toThrow(/not found/);
    com.updateDraft("mgr", d.id, { title: "Water cut", body: "Final text" });
    com.publishDraft("mgr", d.id);
    expect(com.announcements("own1")[0]).toMatchObject({ title: "Water cut", body: "Final text", status: "published" });
    const e = com.saveDraft("mgr", { title: "Wrong", body: "x" });
    com.discardDraft("mgr", e.id);
    expect(titles(com, "mgr")).toEqual(["Water cut"]);
  });
  it("M20-01: a published announcement cannot be changed or deleted, and residents cannot write drafts", () => {
    const { com, book } = setup();
    const a = com.announce("mgr", { title: "Published", body: "x" });
    const before = JSON.stringify(book.snapshot());
    for (const f of [() => com.updateDraft("mgr", a.id, { title: "Changed", body: "y" }), () => com.discardDraft("mgr", a.id), () => com.publishDraft("mgr", a.id)]) expect(f).toThrow(/already published/);
    expect(JSON.stringify(book.snapshot())).toBe(before);
    const d = com.saveDraft("mgr", { title: "D", body: "x" });
    for (const f of [() => com.saveDraft("own1", { title: "x", body: "y" }), () => com.updateDraft("own1", d.id, { title: "x", body: "y" }), () => com.publishDraft("own1", d.id), () => com.discardDraft("own1", d.id)]) expect(f).toThrow(/Not permitted/);
  });
  it("M20-02: owners and tenants see only what is for them; nobody can confirm an announcement for others", () => {
    const { com } = setup();
    com.announce("mgr", { title: "Owners", body: "x", audience: "owners" });
    const t = com.announce("mgr", { title: "Tenants", body: "x", audience: "tenants" });
    com.announce("mgr", { title: "All", body: "x" });
    expect(titles(com, "own1").sort()).toEqual(["All", "Owners"]);
    expect(titles(com, "ten2").sort()).toEqual(["All", "Tenants"]);
    expect(() => com.confirm("own1", t.id)).toThrow(/not found/);
  });
  it("M20-03: a scheduled announcement appears on its date in the time zone of the building", () => {
    const { com, clock } = setup();
    const d = com.saveDraft("mgr", { title: "Later", body: "x" });
    expect(com.publishDraft("mgr", d.id, "2027-02-12").status).toBe("scheduled");
    expect(titles(com, "own1")).toEqual([]);
    clock.now = "2027-02-11T21:59:00Z"; // 23:59 in Athens
    expect(titles(com, "own1")).toEqual([]);
    clock.now = "2027-02-11T22:01:00Z"; // 00:01 on 12 February in Athens
    expect(com.announcements("own1")[0]).toMatchObject({ title: "Later", status: "published" });
    expect(() => com.discardDraft("mgr", d.id)).toThrow(/already published/);
  });
  it("M20-03: a scheduled announcement can go back to a draft before its date; a past or false date is refused", () => {
    const { com, clock } = setup();
    const d = com.saveDraft("mgr", { title: "Later", body: "x" });
    for (const bad of ["2027-02-09", "2027-02-30", "tomorrow"]) expect(() => com.publishDraft("mgr", d.id, bad)).toThrow();
    com.publishDraft("mgr", d.id, "2027-02-12");
    com.unschedule("mgr", d.id);
    clock.now = "2027-02-20T09:00:00Z";
    expect(titles(com, "own1")).toEqual([]);
    expect(com.announcements("mgr")[0]?.status).toBe("draft");
  });
});
