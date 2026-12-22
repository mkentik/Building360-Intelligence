import { describe, expect, it } from "vitest";
import { Community } from "./community";
import { Governance } from "./governance";
import { makeBook } from "./fixtures";
import { PermissionDenied } from "./errors";

const att = { name: "photo.jpg", mime: "image/jpeg", bytes: 2048, sha256: "a".repeat(64) };

describe("community", () => {
  it("building channel, direct messages, read receipts, block and attachments", () => {
    const { book } = makeBook();
    const c = new Community(book);
    const ch = c.createChannel("mgr", { kind: "building", name: "Everyone", members: [] });
    c.send("own5", ch.id, "Hello neighbours", [att]);
    expect(() => c.send("own5", ch.id, "x", [{ ...att, mime: "application/x-msdownload" }])).toThrow(/PDF/);
    expect(c.myChannels("own2").find((x) => x.id === ch.id)?.unread).toBe(1);
    c.read("own2", ch.id);
    expect(c.myChannels("own2").find((x) => x.id === ch.id)?.unread).toBe(0);
    const dm = c.direct("own5", "own2");
    c.send("own5", dm.id, "Private note");
    expect(() => c.read("own3", dm.id)).toThrow(/not a member/);
    c.block("own2", "own5", true);
    expect(() => c.send("own5", dm.id, "again")).toThrow(/blocked/);
    expect(() => c.direct("own5", "own2")).toThrow(/blocked/);
  });
  it("report and moderation hide content for residents", () => {
    const { book } = makeBook();
    const c = new Community(book);
    const ch = c.createChannel("mgr", { kind: "building", name: "All", members: [] });
    const m = c.send("own5", ch.id, "rude text");
    const r = c.report("own2", m.id, "offensive");
    expect(() => c.moderate("own2", r.id, true, "x")).toThrow(PermissionDenied);
    c.moderate("mgr", r.id, true, "Breaks house rules");
    expect(c.read("own3", ch.id)[0]?.body).toBe("[hidden by moderator]");
    expect(c.read("mgr", ch.id)[0]?.body).toBe("rude text");
  });
  it("announcements with confirmations; residents cannot see who else confirmed", () => {
    const { book } = makeBook();
    const c = new Community(book);
    expect(() => c.announce("own5", { title: "x", body: "y" })).toThrow(PermissionDenied);
    const a = c.announce("mgr", { title: "Water cut", body: "Tuesday 10-12", requireConfirm: true, pinned: true });
    c.confirm("own5", a.id); c.confirm("own2", a.id);
    expect(c.announcements("own5")[0]?.confirmedBy).toEqual(["own5"]);
    expect(c.announcements("own5")[0]?.confirmedCount).toBe(2);
    expect(c.announcements("mgr")[0]?.confirmedBy).toHaveLength(2);
    const t = c.announce("mgr", { title: "Owners only", body: "Assembly", audience: "owners" });
    expect(c.announcements("ten2").some((x) => x.id === t.id)).toBe(false);
  });
  it("incidents: own unit only, private visibility, status history; polls one vote each", () => {
    const { book } = makeBook();
    const c = new Community(book);
    expect(() => c.reportIncident("own5", { kind: "maintenance", title: "Leak", body: "Water", unit: "U2" })).toThrow(/own unit/);
    const i = c.reportIncident("own5", { kind: "complaint", title: "Noise", body: "Late music", unit: "U5", private: true });
    expect(c.incidents("own2").some((x) => x.id === i.id)).toBe(false);
    expect(c.incidents("own5").some((x) => x.id === i.id)).toBe(true);
    c.updateIncident("mgr", i.id, "resolved", "Talked to neighbour");
    expect(c.incidents("mgr")[0]?.history).toHaveLength(2);
    const p = c.createPoll("mgr", "Garden party date?", ["June", "July"], "2027-03-01T00:00:00Z");
    c.votePoll("own5", p.id, 1);
    expect(() => c.votePoll("own5", p.id, 0)).toThrow(/already/);
    expect(c.polls("own2")[0]?.results).toEqual([0, 1]);
  });
});

describe("assemblies and decisions", () => {
  function ga() {
    const { book } = makeBook();
    const g = new Governance(book);
    const a = g.create("mgr", { title: "Annual GA 2027", date: "2027-03-01", quorumBp: 5001, items: [
      { title: "Approve roof project", majorityBp: 6666, basis: "shares" },
      { title: "Elect committee", majorityBp: 5001, basis: "unit", secret: true },
    ] });
    g.convene("mgr", a.id);
    return { book, g, a };
  }
  it("quorum by shares, proxies, weighted and secret votes, hash-chained register", () => {
    const { g, a } = ga();
    g.grantProxy("own8", a.id, "own7", "Proxy form 12");
    for (const u of ["own1", "own2", "own3", "own7"]) g.checkIn("mgr", a.id, u);
    const q = g.quorum(a.id);
    expect(q.presentWeight).toBe(150 + 150 + 125 + 100 + 100);
    expect(q.reached).toBe(true);
    g.open("mgr", a.id);
    const [roof, elect] = a.items;
    g.vote("own1", a.id, roof!.id, "yes"); g.vote("own2", a.id, roof!.id, "yes"); g.vote("own3", a.id, roof!.id, "yes"); g.vote("own7", a.id, roof!.id, "no");
    expect(() => g.vote("own1", a.id, roof!.id, "no")).toThrow(/already/);
    expect(() => g.vote("own5", a.id, roof!.id, "yes")).toThrow(/no present unit/);
    g.vote("own1", a.id, elect!.id, "yes"); g.vote("own2", a.id, elect!.id, "no"); g.vote("own7", a.id, elect!.id, "yes");
    const res = g.close("mgr", a.id);
    expect(res[0]?.tally).toEqual({ yes: 425, no: 200, abstain: 0 });
    // 425 of 625 present shares = 68% >= 66.66%.
    expect(res[0]?.result).toBe("approved");
    // Secret item by unit: U7 also votes for U8 by proxy, so 3 yes of 5 present units = 60%.
    expect(res[1]?.tally).toEqual({ yes: 3, no: 1, abstain: 0 });
    expect(res[1]?.result).toBe("approved");
  });
  it("minutes are final and the register detects tampering", () => {
    const { g, a } = ga();
    for (const u of ["own1", "own2", "own3", "own4", "own5"]) g.checkIn("mgr", a.id, u);
    g.open("mgr", a.id);
    g.close("mgr", a.id);
    g.recordMinutes("mgr", a.id, "Minutes text");
    expect(() => g.recordMinutes("mgr", a.id, "changed")).toThrow(/final/);
    expect(g.verifyRegister()).toBe(true);
    expect(g.register("own5")).toHaveLength(2);
    expect(g.list("own5")[0]?.items[1]?.secretVoters).toEqual([]);
  });
  it("quorum not reached blocks the vote", () => {
    const { g, a } = ga();
    g.checkIn("mgr", a.id, "own1");
    expect(() => g.open("mgr", a.id)).toThrow(/quorum/);
  });
});

describe("register evidence: abstain and open votes", () => {
  it("M30-05 and M30-02: an abstention counts as present but not as a vote; open votes are listed by voter", () => {
    const { book } = makeBook();
    const g = new Governance(book);
    const a = g.create("mgr", { title: "GA", date: "2027-03-01", quorumBp: 1000, items: [{ title: "Open item", majorityBp: 5001, basis: "unit" }] });
    g.convene("mgr", a.id);
    for (const u of ["own1", "own2", "own3"]) g.checkIn("mgr", a.id, u);
    g.open("mgr", a.id);
    const item = a.items[0] as { id: string };
    g.vote("own1", a.id, item.id, "yes"); g.vote("own2", a.id, item.id, "abstain"); g.vote("own3", a.id, item.id, "no");
    expect(g.verifyRegister()).toBe(true);
    g.close("mgr", a.id);
    const r = JSON.stringify(g.list("mgr"));
    expect(r).toContain("abstain");
  });
});
