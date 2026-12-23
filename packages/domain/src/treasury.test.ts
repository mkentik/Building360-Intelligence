import { describe, expect, it } from "vitest";
import { Treasury, parseBankCsv } from "./treasury";
import { equalRule, makeBook } from "./fixtures";
import { PermissionDenied } from "./errors";

function billed() {
  const ctx = makeBook({ now: "2027-01-05T09:00:00Z" });
  const { book } = ctx;
  book.defineService("mgr", { id: "cleaning", labels: { el: "Καθαριότητα", en: "Cleaning" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule() });
  book.draftExpense("mgr", { serviceId: "cleaning", month: "2027-01", amountMinor: 8000, description: "Cleaning Jan", evidence: "INV-C1", date: "2027-01-03" });
  const pv = book.previewPeriod("mgr", "2027-01");
  book.publishPeriod("mgr", "2027-01", pv.token, "pub", "2027-01-15");
  return { ...ctx, t: new Treasury(book) };
}

describe("treasury", () => {
  it("parses untrusted bank CSV strictly", () => {
    expect(parseBankCsv("date;amount;ref\n2027-02-01;10,00;U5 payment\n2027-02-02;-5.50;fee")).toEqual([
      { date: "2027-02-01", amountMinor: 1000, reference: "U5 payment" }, { date: "2027-02-02", amountMinor: -550, reference: "fee" }]);
    expect(() => parseBankCsv("2027-02-01;1e5;x")).toThrow(/amount/);
    expect(() => parseBankCsv("01/02/2027;1;x")).toThrow(/date/);
  });
  it("bank import suggests, a person confirms, duplicates are ignored", () => {
    const { t, book, clock } = billed();
    clock.now = "2027-02-03T09:00:00Z";
    expect(t.importBank("treas", "2027-02-01;10.00;Transfer for U5\n2027-02-01;3.00;unknown")).toEqual({ added: 2, duplicates: 0 });
    expect(t.importBank("treas", "2027-02-01;10.00;Transfer for U5")).toEqual({ added: 0, duplicates: 1 });
    const line = t.bankLines("treas")[0]!;
    expect(line.suggestion?.unit).toBe("U5");
    expect(book.payments("treas", "U5")).toHaveLength(0);
    t.confirmMatch("treas", line.id, "U5");
    expect(book.unitBalanceFor("treas", "U5").outstandingMinor).toBe(0);
    expect(() => t.confirmMatch("treas", line.id, "U5")).toThrow(/already/);
    expect(() => t.importBank("own5", "x")).toThrow(PermissionDenied);
  });
  it("aging, statements, budget vs actual with a scenario", () => {
    const { t, clock } = billed();
    clock.now = "2027-03-20T09:00:00Z";
    const aging = t.aging("treas", "2027-03-20");
    expect(aging).toHaveLength(8);
    expect(aging[0]).toMatchObject({ d90: 1000, total: 1000 }); // 64 days late
    expect(() => t.aging("own5", "2027-03-20")).toThrow(PermissionDenied);
    t.setBudget("mgr", 2027, { cleaning: 96000 }, "GA 2026-12");
    expect(t.budgetVsActual("mgr", 2027, 1000)[0]).toEqual({ serviceId: "cleaning", budgetMinor: 105600, actualMinor: 8000, varianceMinor: -97600 });
    const s = t.statements("aud");
    expect(s.balanced).toBe(true);
    expect(s.income.contributionsMinor).toBe(8000);
  });
  it("debt arrangement with true-up and progress", () => {
    const { t, book, clock } = billed();
    clock.now = "2027-02-01T09:00:00Z";
    const a = t.arrange("mgr", "U2", 3, "2027-02-28", "Signed plan 7");
    expect(a.installments.map((i) => i.amountMinor)).toEqual([333, 333, 334]);
    book.recordPayment("treas", { unit: "U2", amountMinor: 333, date: "2027-02-01", method: "cash", reference: "inst 1", key: "i1" });
    expect(t.arrangementStatus("own2", a.id, "2027-03-31")).toMatchObject({ paidMinor: 333, dueSoFarMinor: 666, behindMinor: 333 });
    expect(() => t.arrangementStatus("own5", a.id, "2027-03-31")).toThrow(PermissionDenied);
    expect(t.arrangements("treas").map((x) => x.id)).toEqual([a.id]);
    expect(() => t.arrangements("own2")).toThrow(PermissionDenied);
  });
  it("sandbox provider: signed webhook, replay and tampering refused", () => {
    const { t, book, clock } = billed();
    clock.now = "2027-02-01T09:00:00Z";
    const i = t.createIntent("own5", "U5", 1000);
    expect(i.rf).toMatch(/^RF\d{2}/);
    expect(() => t.createIntent("own5", "U2", 1000)).toThrow(PermissionDenied);
    // Staff who record payments may issue a payment request for any unit; others may not.
    const staff = t.createIntent("mgr", "U2", 500);
    expect(() => t.createIntent("dep", "U2", 500)).toThrow(PermissionDenied);
    // Intents are visible to staff in full and to a resident only for their own unit.
    expect(t.intents("treas").map((x) => x.id)).toEqual([i.id, staff.id]);
    expect(t.intents("own5").map((x) => x.id)).toEqual([i.id]);
    expect(t.intents("own2").map((x) => x.id)).toEqual([staff.id]);
    expect(t.intents("con")).toEqual([]);
    const body = JSON.stringify({ id: "evt_1", type: "payment.succeeded", intentId: i.id, providerTxId: "mock_tx_9", amountMinor: 1000 });
    const now = 1_800_000_000;
    expect(() => t.handleWebhook(body, t.signWebhook(body, now).replace(/.$/, "0"), now)).toThrow(/signature/);
    expect(() => t.handleWebhook(body, t.signWebhook(body, now - 1000), now)).toThrow(/tolerance/);
    const tampered = body.replace("1000", "1");
    expect(() => t.handleWebhook(tampered, t.signWebhook(body, now), now)).toThrow(/signature/);
    const r = t.handleWebhook(body, t.signWebhook(body, now), now);
    expect(r).toMatchObject({ duplicate: false, note: expect.stringMatching(/Not a fiscal receipt/) });
    expect(t.handleWebhook(body, t.signWebhook(body, now), now)).toEqual({ duplicate: true });
    expect(book.accountBalance("provider:clearing", "debit")).toBe(1000);
    expect(book.reconcile("aud").ok).toBe(true);
  });
  it("reminders: in-app, throttled, opt-out respected, private per unit", () => {
    const { t, clock } = billed();
    clock.now = "2027-02-10T09:00:00Z";
    t.setReminderOptOut("mgr", "U8", true);
    const sent = t.sendReminders("mgr", "2027-02-10");
    expect(sent).toEqual(["U1", "U2", "U3", "U4", "U5", "U6", "U7"]);
    expect(t.sendReminders("mgr", "2027-02-12")).toEqual([]);
    expect(t.myReminders("own5", "U5")).toHaveLength(1);
    expect(() => t.myReminders("own5", "U2")).toThrow(PermissionDenied);
  });
});
