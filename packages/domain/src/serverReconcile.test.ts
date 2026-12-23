import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { equalRule, makeBook, sharesRule } from "./fixtures";
import { Onboarding } from "./onboarding";

/**
 * A complete client ledger used by supabase/tests/90_reconcile.sql: the database must find no difference in it,
 * and must find every difference that the test puts in. `UPDATE_GOLDEN=1` rewrites the fixture.
 */
const FILE = resolve(dirname(fileURLToPath(import.meta.url)), "../../../tests/golden/server-ledger.json");

export function ledger() {
  const { book } = makeBook();
  const svc = (id: string, payableTo: "supplier" | "manager", rule = equalRule()) => book.defineService("mgr", { id, labels: { el: id, en: id }, category: "operations", payer: "owner", payableTo, rule });
  svc("clean", "supplier"); svc("lift", "supplier", sharesRule()); svc("fee", "manager");
  book.importOpeningBalances("mgr", [{ unit: "U1", amountMinor: 1234 }, { unit: "U2", amountMinor: 0 }], "2026-12-31", "open");
  book.setApprovalThreshold("mgr", 50000, "Assembly");
  book.draftExpense("mgr", { serviceId: "clean", month: "2027-01", amountMinor: 45001, description: "Cleaning", evidence: "SYN-1", date: "2027-01-05" });
  const big = book.draftExpense("treas", { serviceId: "lift", month: "2027-01", amountMinor: 77777, description: "Lift", evidence: "SYN-2", date: "2027-01-05" });
  book.draftExpense("mgr", { serviceId: "fee", month: "2027-01", amountMinor: 6000, description: "Fee", evidence: "SYN-3", date: "2027-01-05" });
  book.approveExpense("mgr", big.id, "Checked");
  book.publishPeriod("mgr", "2027-01", book.previewPeriod("mgr", "2027-01").token, "pub");
  const pay = (unit: string, amountMinor: number, method: "bank" | "cash", key: string) => book.recordPayment("treas", { unit, amountMinor, date: "2027-02-01", method, reference: key, key });
  pay("U1", 100000, "bank", "p1"); // more than owed: leaves a credit
  pay("U2", 5000, "cash", "p2");
  const wrong = pay("U3", 7000, "bank", "p3");
  book.reversePayment("treas", wrong.payment.id, "Entered twice", "rp3");
  book.refundCredit("treas", { unit: "U1", amountMinor: 1000, method: "bank", reason: "Overpaid", key: "rf" });
  const adj = book.postAdjustment("mgr", { unit: "U4", amountMinor: 500, reason: "Key copy", key: "adj" });
  book.reverseCharge("mgr", adj, "Wrong unit", "radj");
  book.paySupplier("treas", { amountMinor: 30000, source: "bank", date: "2027-02-02", reference: "SYN-B", key: "d1" });
  book.paySupplier("treas", { amountMinor: 4000, source: "cash", date: "2027-02-02", reference: "SYN-C", key: "d2" });
  book.paySupplier("mgr", { amountMinor: 20000, source: "manager", date: "2027-02-02", reference: "SYN-M", key: "d3" });
  book.reimburseManager("treas", { amountMinor: 15000, method: "bank", date: "2027-02-03", reference: "SYN-R", key: "d4" });
  new Onboarding(book).setAccount("mgr", "GR1601101250000000012300695", "Synthetic");
  return book;
}
describe("ledger fixture for the server reconciliation", () => {
  it("reconciles in the client core and equals the stored fixture", () => {
    const book = ledger();
    expect(book.reconcile("mgr")).toEqual({ ok: true, problems: [] });
    const text = JSON.stringify(book.snapshot(), null, 1) + "\n";
    if (process.env["UPDATE_GOLDEN"] === "1" || !existsSync(FILE)) writeFileSync(FILE, text);
    expect(readFileSync(FILE, "utf8")).toBe(text);
  });
});
