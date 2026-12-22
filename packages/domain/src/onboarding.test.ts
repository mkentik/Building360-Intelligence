import { describe, expect, it } from "vitest";
import { Book } from "./book";
import { equalRule, fixtureUnits, makeBook } from "./fixtures";
import { Funds } from "./funds";
import { installmentPlan, normalizeIban, Onboarding } from "./onboarding";

const err = (code: string) => expect.objectContaining({ code }) as Error;
/** Published example IBANs, not real accounts. */
const GR = "GR16 0110 1250 0000 0001 2300 695";
const DE = "DE89 3704 0044 0532 0130 00";

function setup() {
  const x = makeBook();
  return { ...x, o: new Onboarding(x.book) };
}
describe("building setup stages", () => {
  it("starts open, follows the real records, and activates only when nothing is open", () => {
    const { book, o } = setup();
    const st = (id: string) => o.stages("mgr").find((s) => s.id === id)?.state;
    expect(st("units")).toBe("done");
    expect(st("owners")).toBe("open");
    expect(() => o.activate("mgr")).toThrowError(err("SETUP_INCOMPLETE"));
    o.addOwners("mgr", fixtureUnits.map((u) => ({ unit: u.code, holder: `Synthetic ${u.code}` })), "2027-01-01", "Deed list (synthetic)");
    expect(st("owners")).toBe("done");
    expect(() => o.addOwners("mgr", [{ unit: "U1", holder: "Again" }], "2027-01-01", "x")).toThrowError(err("SHARE_OVER_100"));
    o.skip("mgr", "opening", "New building, all balances are zero");
    expect(() => o.skip("mgr", "services", "later")).toThrowError(err("NOT_SKIPPABLE"));
    expect(() => o.skip("mgr", "reserve", " ")).toThrow();
    book.defineService("mgr", { id: "clean", labels: { el: "Καθαριότητα", en: "Cleaning" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule() });
    book.setManagerTerms("mgr", [{ holder: "Synthetic U1", excludedUnits: ["U1"], startsInclusive: "2027-01-01", endsExclusive: "2028-01-01" }]);
    expect(o.setAccount("mgr", GR, "Synthetic house account")).toBe("recorded");
    o.skip("mgr", "reserve", "No reserve yet");
    o.activate("mgr");
    expect(o.activation()?.by).toBe("mgr");
    expect(() => o.activate("mgr")).toThrowError(err("ALREADY_ACTIVE"));
    expect(() => o.stages("own1")).toThrow();
  });
  it("one bad owner row leaves nothing behind", () => {
    const { book, o } = setup();
    expect(() => o.addOwners("mgr", [{ unit: "U1", holder: "A" }, { unit: "U2", holder: " " }], "2027-01-01", "x")).toThrow();
    expect(o.stages("mgr").find((s) => s.id === "owners")?.count).toBe(0);
    expect(book.snapshot().expenses).toHaveLength(0);
  });
  it("the setup survives save and load, so a second session continues it", () => {
    const { book, o } = setup();
    o.skip("mgr", "opening", "Zero");
    const again = new Onboarding(Book.restore(JSON.parse(JSON.stringify(book.snapshot())) as ReturnType<Book["snapshot"]>, () => "2027-02-11T09:00:00Z"));
    expect(again.stages("mgr").find((s) => s.id === "opening")).toMatchObject({ state: "skipped", reason: "Zero" });
  });
  it("the dry run adds up to the cent, shows exemptions and writes nothing", () => {
    const { book, o } = setup();
    book.setManagerTerms("mgr", [{ holder: "x", excludedUnits: ["U1"], startsInclusive: "2027-01-01", endsExclusive: "2028-01-01" }]);
    book.defineService("mgr", { id: "fee", labels: { el: "Αμοιβή", en: "Fee" }, category: "management", payer: "owner", payableTo: "manager", rule: equalRule({ excludeManagerUnits: true }) });
    const before = JSON.stringify(book.snapshot());
    const r = o.dryRun("mgr", "2027-02", [{ serviceId: "fee", amountMinor: 6000 }]);
    expect(r.conserved).toBe(true);
    expect(r.byUnit["U1"] ?? 0).toBe(0);
    expect(Object.values(r.byUnit).filter((x) => x > 0).sort()).toEqual([857, 857, 857, 857, 857, 857, 858]);
    expect(r.exemptions[0]?.unit).toBe("U1");
    expect(book.snapshot().expenses).toHaveLength(0);
    expect(book.snapshot().charges).toEqual((JSON.parse(before) as { charges: unknown[] }).charges);
  });
  it("creating a fund closes the reserve stage", () => {
    const { book, o } = setup();
    new Funds(book).create("mgr", { labels: { el: "Στέγη", en: "Roof" }, purpose: "project", autoStopAtTarget: true, targetMinor: 480000, startMonth: "2027-03", deadline: "2028-02", contingencyBp: 0, inflationBpPerYear: 0, weighting: { kind: "equal" }, exemptions: [], evidence: "Decision" });
    expect(o.stages("mgr").find((s) => s.id === "reserve")?.state).toBe("done");
  });
});
describe("bank account", () => {
  it("checks the IBAN digits", () => {
    expect(normalizeIban(GR.toLowerCase())).toBe("GR1601101250000000012300695");
    expect(() => normalizeIban("GR16 0110 1250 0000 0001 2300 696")).toThrowError(err("INVALID_IBAN"));
    expect(() => normalizeIban("4111 1111 1111 1111")).toThrowError(err("INVALID_IBAN"));
  });
  it("a change waits for another person, and an old bill keeps the old account", () => {
    const { book, clock, o } = setup();
    book.defineService("mgr", { id: "clean", labels: { el: "Κ", en: "C" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule() });
    o.setAccount("mgr", GR, "House");
    book.draftExpense("mgr", { serviceId: "clean", month: "2027-01", amountMinor: 8000, description: "x", evidence: "y", date: "2027-01-05" });
    book.publishPeriod("mgr", "2027-01", book.previewPeriod("mgr", "2027-01").token, "k");
    clock.now = "2027-02-11T09:00:00Z";
    expect(o.setAccount("mgr", DE, "House")).toBe("pending");
    expect(() => o.decideAccount("mgr", true)).toThrowError(err("SEPARATION_OF_DUTIES"));
    expect(o.accounts("mgr").current?.iban).toMatch(/^GR/);
    o.decideAccount("treas", true);
    expect(o.accounts("mgr").current?.iban).toMatch(/^DE/);
    expect(o.accountForBill("2027-01")?.iban).toMatch(/^GR/);
    expect(o.accountForBill("2027-02")).toBeNull();
  });
});
it("instalments: 100 cents over 3 is 33, 33, 34 and EUR 4,800 over 12 is 400 a month", () => {
  expect(installmentPlan(100, 3)).toEqual([33, 33, 34]);
  expect(new Set(installmentPlan(480000, 12))).toEqual(new Set([40000]));
  expect(() => installmentPlan(0, 3)).toThrow();
});
