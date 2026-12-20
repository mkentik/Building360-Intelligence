/**
 * Intelligence (M41-M46). Everything here returns SUGGESTIONS. Nothing posts, pays, approves or
 * decides. Rule-based checks are labelled "Rule-based"; model output comes only from the local
 * MockAiProvider and is labelled "Simulated". All input text is untrusted.
 */
import type { Book } from "./book";
import type { Subscription } from "./subscription";
import type { RuleInput } from "./book";
import type { Statement } from "./types";

export type Label = "Rule-based" | "Simulated" | "Estimate";
export interface Finding { kind: string; severity: "info" | "warning" | "high"; text: string; label: Label; refs: string[] }

/** Removes instruction-like content from untrusted text before any model sees it. */
export function sanitizeUntrusted(input: string, max = 8000): { text: string; flagged: boolean } {
  const patterns = [/ignore (all |any )?(previous|prior|above) (instructions|rules)/gi, /disregard .{0,40}instructions/gi, /you are now .{0,60}/gi, /system prompt/gi, /<\/?(system|assistant|user|tool)[^>]*>/gi, /\b(approve|pay|transfer|publish|delete)\b.{0,40}\b(now|immediately|automatically)\b/gi, /```[\s\S]*?```/g];
  let t = input.slice(0, max);
  let flagged = input.length > max;
  // eslint-disable-next-line no-control-regex
  t = t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "");
  for (const p of patterns) if (p.test(t)) { flagged = true; t = t.replace(p, "[removed]"); }
  return { text: t, flagged };
}

export interface AiProvider { readonly name: string; readonly simulated: boolean; complete(task: string, context: string): { text: string; credits: number; costMinor: number } }
/** Local, free, deterministic stand-in. Never calls a network. */
export class MockAiProvider implements AiProvider {
  readonly name = "mock-local";
  readonly simulated = true;
  complete(task: string, context: string) {
    const words = context.split(/\s+/).filter(Boolean).length;
    return { text: `[Simulated ${task}] Reviewed ${words} words. Key points are listed from the structured data above; verify before acting.`, credits: 1, costMinor: 0 };
  }
}

/** Runs a model task through the cost guard (reserve, settle) and the sanitizer. */
export function runAi(sub: Subscription, provider: AiProvider, opId: string, task: string, untrusted: string) {
  const clean = sanitizeUntrusted(untrusted);
  sub.reserve(opId, 1, 5);
  try {
    const r = provider.complete(task, clean.text);
    sub.settle(opId, r.credits, r.costMinor);
    return { text: r.text, label: (provider.simulated ? "Simulated" : "Estimate") as Label, injectionFlagged: clean.flagged };
  } catch (e) {
    sub.release(opId);
    throw e;
  }
}

/** Invoice field extraction from untrusted text: suggestions only, a person confirms them. */
export function analyzeInvoiceText(raw: string) {
  const { text, flagged } = sanitizeUntrusted(raw);
  const amounts = [...text.matchAll(/(?:total|σύνολο|πληρωτέο|amount due)[^\d]{0,20}(\d{1,7})[.,](\d{2})/gi)].map((m) => Number(m[1]) * 100 + Number(m[2]));
  const vat = /(?:vat|φπα)[^\d]{0,20}(\d{1,2})\s?%/i.exec(text);
  const date = /(\d{4}-\d{2}-\d{2})|(\d{2})[/.](\d{2})[/.](\d{4})/.exec(text);
  const inv = /(?:invoice|τιμολόγιο|αρ\.?)\s*(?:no\.?|#|αριθμ\w*)?\s*[:-]?\s*([A-Z0-9-]{3,20})/i.exec(text);
  return {
    totalMinor: amounts.length ? Math.max(...amounts) : null,
    vatPercent: vat ? Number(vat[1]) : null,
    date: date ? (date[1] ?? `${date[4]}-${date[3]}-${date[2]}`) : null,
    invoiceRef: inv?.[1] ?? null,
    label: "Rule-based" as Label, injectionFlagged: flagged, note: "Check every field against the original before saving.",
  };
}

/** Duplicate invoice detection over draft and published expenses. */
export function findDuplicates(book: Book, userId: string): Finding[] {
  const ex = book.expenses(userId);
  const out: Finding[] = [];
  for (let i = 0; i < ex.length; i++) for (let j = i + 1; j < ex.length; j++) {
    const a = ex[i]!, b = ex[j]!;
    const sameRef = a.invoiceRef && a.invoiceRef === b.invoiceRef && a.supplier === b.supplier;
    const sameAmt = a.kind !== "recurring" && b.kind !== "recurring" && a.amountMinor === b.amountMinor && a.serviceId === b.serviceId && Math.abs(Date.parse(a.date) - Date.parse(b.date)) <= 30 * 86400000;
    const sameEvidence = a.evidence.trim().toLowerCase() === b.evidence.trim().toLowerCase() && a.kind !== "recurring";
    if (sameRef || sameAmt || sameEvidence) out.push({ kind: "duplicate", severity: "high", label: "Rule-based", refs: [a.id, b.id], text: `Possible duplicate: ${a.id} and ${b.id} (${sameRef ? "same invoice number" : sameEvidence ? "same evidence" : "same amount and service within 30 days"})` });
  }
  return out;
}

/** Anomaly: a published month that deviates more than 50% from the median of earlier months per service. */
export function findAnomalies(book: Book, userId: string): Finding[] {
  const ex = book.expenses(userId).filter((e) => e.status === "published");
  const by: Record<string, Record<string, number>> = {};
  for (const e of ex) { const s = (by[e.serviceId] ??= {}); s[e.period] = (s[e.period] ?? 0) + e.amountMinor; }
  const out: Finding[] = [];
  for (const [svc, months] of Object.entries(by)) {
    const ms = Object.keys(months).sort();
    for (let i = 3; i < ms.length; i++) {
      const prev = ms.slice(0, i).map((m) => months[m] as number).sort((a, b) => a - b);
      const med = prev[(prev.length - (prev.length % 2)) / 2] as number;
      const cur = months[ms[i] as string] as number;
      if (med > 0 && (cur * 2 > med * 3 || cur * 2 < med)) out.push({ kind: "anomaly", severity: "warning", label: "Rule-based", refs: [svc, ms[i] as string], text: `${svc} in ${ms[i]}: ${cur} vs usual ${med} cents` });
    }
  }
  return out;
}

/** Explains a statement in plain words from the ledger data (deterministic, not AI). */
export function explainStatement(st: Statement, locale: "el" | "en"): string[] {
  const eur = (c: number) => `€${(c - (c % 100)) / 100}.${String(Math.abs(c % 100)).padStart(2, "0")}`;
  const lines = st.lines.map((l) => {
    const name = l.label[locale];
    if (l.status === "exempt") return locale === "el" ? `${name}: €0.00, εξαίρεση (${l.exempt?.reason ?? ""}).` : `${name}: €0.00, exempt (${l.exempt?.reason ?? ""}).`;
    const r = l.roundingAdjustmentMinor ? (locale === "el" ? ` Περιλαμβάνει ${l.roundingAdjustmentMinor} λεπτό στρογγυλοποίησης.` : ` Includes ${l.roundingAdjustmentMinor} cent rounding.`) : "";
    return locale === "el" ? `${name}: ${eur(l.amountMinor)}, πληρώθηκαν ${eur(l.paidMinor)}, υπόλοιπο ${eur(l.outstandingMinor)}.${r}` : `${name}: ${eur(l.amountMinor)}, paid ${eur(l.paidMinor)}, remaining ${eur(l.outstandingMinor)}.${r}`;
  });
  lines.push(locale === "el" ? `Προηγούμενο υπόλοιπο ${eur(st.previousBalanceMinor)}. Σύνολο οφειλής ${eur(st.totalDueMinor)}.` : `Previous balance ${eur(st.previousBalanceMinor)}. Total due ${eur(st.totalDueMinor)}.`);
  return lines;
}

/** Turns a short request into a rule DRAFT. A manager must review and approve it as a normal rule. */
export function suggestRule(request: string, units: string[]): { draft: RuleInput | null; explanation: string; label: Label; injectionFlagged: boolean } {
  const { text, flagged } = sanitizeUntrusted(request, 500);
  const t = text.toLowerCase();
  const excluded = units.filter((u) => new RegExp(`(except|excluding|without|εκτός)[^.]*\\b${u.toLowerCase()}\\b`).test(t));
  const shares = /(share|χιλιοστ|mil|ownership)/.test(t);
  const area = /(m2|m²|square|τετραγων|area)/.test(t);
  if (!/(split|divide|μοιρ|κατανομ|equal|ίσα|share|χιλιοστ|area)/.test(t)) return { draft: null, explanation: "Could not understand the request. Use the rule form.", label: "Rule-based", injectionFlagged: flagged };
  const draft: RuleInput = {
    effectiveFrom: "", evidence: "", split: { kind: "single", method: shares ? { kind: "weighted", weight: "mil" } : area ? { kind: "weighted", weight: "m2" } : { kind: "equal" } },
    denominator: { kind: "eligible" }, exclusions: excluded.map((unit) => ({ unit, reason: "requested exclusion (confirm reason)" })), excludeManagerUnits: /manager|διαχειρ/.test(t), midPeriod: "reject", rotateRemainder: false,
  };
  return { draft, explanation: `${shares ? "By ownership shares" : area ? "By area" : "Equal split"}${excluded.length ? `, excluding ${excluded.join(", ")}` : ""}. Fill in the start date and decision reference, then approve.`, label: "Rule-based", injectionFlagged: flagged };
}

/** Contract analysis: dates, notice period and auto-renewal (rule-based). */
export function analyzeContract(raw: string) {
  const { text, flagged } = sanitizeUntrusted(raw, 50000);
  const dates = [...text.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)].map((m) => m[1] as string);
  const notice = /(\d{1,3})\s*(days|ημέρες|ημερών)\s*(notice|προειδοποίηση|πριν)/i.exec(text) ?? /(notice|προειδοποίηση)[^\d]{0,30}(\d{1,3})\s*(days|ημέρ)/i.exec(text);
  return { dates, noticeDays: notice ? Number(notice[1] && /^\d+$/.test(notice[1]) ? notice[1] : notice[2]) : null, autoRenewal: /(auto(matic)?(ally)?[- ]renew|σιωπηρ\w* ανανέωση|αυτόματη ανανέωση)/i.test(text), label: "Rule-based" as Label, injectionFlagged: flagged };
}

/** Next-month forecast per service: average of the last 3 published months (estimate). */
export function forecastExpenses(book: Book, userId: string) {
  const ex = book.expenses(userId).filter((e) => e.status === "published");
  const by: Record<string, Record<string, number>> = {};
  for (const e of ex) { const s = (by[e.serviceId] ??= {}); s[e.period] = (s[e.period] ?? 0) + e.amountMinor; }
  return Object.entries(by).map(([svc, m]) => {
    const last = Object.keys(m).sort().slice(-3).map((k) => m[k] as number);
    const total = last.reduce((a, b) => a + b, 0);
    return { serviceId: svc, nextMonthMinor: (total - (total % last.length)) / last.length, basedOnMonths: last.length, label: "Estimate" as Label };
  });
}

/** Building health score 0-100 from verified ledger and register facts, with each factor shown. */
export function healthScore(input: { collectedMinor: number; billedMinor: number; overdueUnits: number; units: number; reserveMinor: number; reserveTargetMinor: number; overdueMaintenance: number; openIncidents: number }) {
  const ratio = (a: number, b: number) => (b <= 0 ? 100 : Number((BigInt(Math.min(a, b)) * 100n) / BigInt(b)));
  const factors = [
    { name: "collection", score: ratio(input.collectedMinor, input.billedMinor), weight: 35 },
    { name: "arrears", score: 100 - ratio(input.overdueUnits, input.units), weight: 20 },
    { name: "reserves", score: ratio(input.reserveMinor, input.reserveTargetMinor), weight: 25 },
    { name: "maintenance", score: Math.max(0, 100 - input.overdueMaintenance * 20), weight: 10 },
    { name: "incidents", score: Math.max(0, 100 - input.openIncidents * 10), weight: 10 },
  ];
  const total = factors.reduce((s, f) => s + f.score * f.weight, 0);
  return { score: (total - (total % 100)) / 100, factors, label: "Rule-based" as Label };
}

/** Rule-based recommendations for maintenance, energy and procurement. */
export function recommendations(input: { overduePlans: string[]; expiringContracts: string[]; lightingKwhPerMonth?: number; pvKwhPerMonth?: number; rfqsWithOneQuote: string[] }): Finding[] {
  const f: Finding[] = [];
  for (const p of input.overduePlans) f.push({ kind: "maintenance", severity: "warning", label: "Rule-based", refs: [p], text: `Plan ${p} is overdue. Create a work order.` });
  for (const c of input.expiringContracts) f.push({ kind: "procurement", severity: "info", label: "Rule-based", refs: [c], text: `Contract ${c} needs a decision before its notice date. Consider an RFQ.` });
  for (const r of input.rfqsWithOneQuote) f.push({ kind: "procurement", severity: "info", label: "Rule-based", refs: [r], text: `RFQ ${r} has one quote. Invite more suppliers before awarding.` });
  if ((input.lightingKwhPerMonth ?? 0) > 300) f.push({ kind: "energy", severity: "info", label: "Estimate", refs: [], text: "Common lighting use is high. Check timers and LED replacement." });
  if (input.pvKwhPerMonth !== undefined && input.pvKwhPerMonth === 0) f.push({ kind: "energy", severity: "warning", label: "Rule-based", refs: [], text: "PV produced 0 kWh. Check the inverter." });
  return f;
}

/** Benchmarks only with at least 5 comparable buildings (anonymity). */
export function benchmark(values: number[], mine: number, minSample = 5) {
  if (values.length < minSample) return { available: false as const, reason: `needs at least ${minSample} comparable buildings` };
  const sorted = [...values].sort((a, b) => a - b);
  const below = sorted.filter((v) => v < mine).length;
  return { available: true as const, sample: values.length, percentile: (below * 100 - ((below * 100) % values.length)) / values.length, medianMinor: sorted[(sorted.length - (sorted.length % 2)) / 2] as number, label: "Estimate" as Label };
}

const HELP: { k: RegExp; el: string; en: string }[] = [
  { k: /(pay|πληρω|εξόφλ)/i, el: "Για πληρωμή: Λογαριασμοί → Πληρωμές. Η απόδειξη είναι επιβεβαίωση πληρωμής, όχι φορολογικό παραστατικό.", en: "To record a payment: Bills → Payments. The receipt confirms payment; it is not a tax document." },
  { k: /(exempt|εξαίρ|manager|διαχειρ)/i, el: "Ο διαχειριστής εξαιρείται από την αμοιβή του. Η κατάσταση δείχνει €0,00 με αιτιολογία.", en: "The manager is excluded from their own fee. The statement shows €0.00 with the reason." },
  { k: /(reserve|αποθεματ|fund|ταμεί)/i, el: "Τα αποθεματικά είναι δεσμευμένα χρήματα. Μεταφορές χρειάζονται έγκριση από άλλο πρόσωπο.", en: "Reserve funds are restricted money. Transfers need approval by another person." },
  { k: /(rotat|εναλλαγ|handover|παράδοσ)/i, el: "Η αλλαγή διαχειριστή γίνεται μόνο μετά από αποδοχή, έγκριση και υπογεγραμμένη παράδοση.", en: "A manager change happens only after acceptance, approval and a signed handover." },
];
export function help(question: string, locale: "el" | "en") {
  const { text } = sanitizeUntrusted(question, 300);
  const plain = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const hit = HELP.find((h) => h.k.test(plain));
  return hit ? { answer: hit[locale], label: "Rule-based" as Label } : { answer: locale === "el" ? "Δεν βρέθηκε απάντηση. Δείτε τον Οδηγό Χρήσης." : "No answer found. See the User Guide.", label: "Rule-based" as Label };
}

