import { elRc1, enRc1, type MessagesRc1 } from "./i18n-rc1";
import { elRc2, enRc2, type MessagesRc2 } from "./i18n-rc2";
import { elRc3, enRc3, type MessagesRc3 } from "./i18n-rc3";
import { elEnt, enEnt, type MessagesEnt } from "./i18n-ent";
import { elO5, enO5, type MessagesO5 } from "./i18n-o5";
import { elConnect, enConnect } from "./i18n-connect";
import { elResidents, enResidents } from "./i18n-residents";

export type Locale = "el" | "en";
export const LOCALES: readonly Locale[] = ["el", "en"];

const en = {
  skip: "Skip to content", appName: "Building360",
  demoBanner: "DEMO ONLY: synthetic data. There are no real records or payments.",
  language: "Language", nav: "Main navigation", persona: "Demo persona (not a login)",
  personaNote: "Switching persona shows what each role can see. It is not authentication.",
  tabHome: "Home", tabBills: "Bills", tabCommunity: "Community", tabMore: "More",
  error: "Not done", cancel: "Cancel", confirm: "Confirm", total: "Total", unit: "Unit", month: "Month", amount: "Amount (EUR)",
  reference: "Reference or note", method: "Method", reason: "Reason", print: "Print or save as PDF", none: "None", date: "Date", status: "Status",
  role_platform_ops: "Platform operator", role_org_admin: "Organisation admin", role_manager: "Manager", role_deputy: "Deputy manager",
  role_treasurer: "Treasurer", role_auditor: "Auditor", role_owner: "Owner", role_tenant: "Tenant", role_contractor: "Contractor", role_committee_voter: "Committee voter",
  homeTitle: "Overview", yourBalance: "Your balance", owed: "Outstanding", credit: "Credit", settled: "Nothing outstanding.",
  managerNow: "Current manager", managerNext: "Next manager", billed: "Billed", collected: "Collected", outstanding: "Outstanding", periods: "Published months",
  unitBalances: "Balance per unit", draftsWaiting: "Draft expenses waiting", aggregateOnly: "You see building totals only, never a single unit's debt.",
  noAccess: "This role has no financial screens. Nothing to show.", contractorNote: "Your assigned work orders are under Maintenance.",
  opsNote: "Platform operators have no access to building finances.",
  billsTitle: "Bills", subExpenses: "Expenses", subPublish: "Preview and publish", subStatements: "Statements", subPayments: "Payments and receipts",
  genRecurring: "Create recurring expenses for this month", generated: "Recurring expenses created", newExpense: "New exceptional expense",
  service: "Service", description: "Description", evidence: "Invoice or decision reference", expenseDate: "Expense date", addDraft: "Add draft",
  draftsEmpty: "No expenses in this month.", remove: "Remove draft", statusDraft: "Draft", statusPublished: "Published",
  amountInvalid: "Enter an amount like 12, 12.5 or 12,50 (no thousands separator).",
  preview: "Preview", previewTitle: "Preview", dueDate: "Due date", perUnit: "Amount per unit", exemptions: "Exemptions", publish: "Publish month",
  confirmPublish: "Publish this month? Published charges can only be corrected by a reversal or adjustment.", publishedOk: "Month published.",
  previewFirst: "Run a preview first. Publishing is only possible for the exact preview you reviewed.", monthLocked: "This month is already published.",
  statementTitle: "Monthly statement", previousBalance: "Previous balance", periodTotal: "This month", paid: "Paid", totalDue: "Total due", creditLabel: "Credit on account",
  exemptManager: "Exempt: manager compensation (term {id})", rounding: "rounding {amount}", noLines: "No charges in this month.",
  st_open: "Open", st_partial: "Partly paid", st_paid: "Paid", st_reversed: "Reversed", st_exempt: "Exempt",
  recordPayment: "Record payment", bank: "Bank", cash: "Cash", credit_method: "Credit applied", recorded: "Payment recorded", receiptTitle: "Receipt",
  settle_full: "Paid in full", settle_partial: "Partial payment, balance remains", settle_credit: "Advance credit",
  unapplied: "Kept as credit", balanceAfter: "Balance after payment", applyCredit: "Apply credit to open charges", reversePayment: "Reverse payment", voided: "Reversed",
  noPayments: "No payments yet.", receipts: "Receipts and payments", allocatedTo: "Applied to",
  servicesTitle: "Services and rules", enabled: "Enabled", disabled: "Disabled", enable: "Enable", disable: "Disable", currentRule: "Current rule",
  from: "from", split_equal: "Equal", split_shares: "By ownership share", split_mixed: "Mixed 50% equal, 50% by share", payer: "Paid by", payableTo: "Payable to",
  payer_owner: "Owner", payer_tenant: "Tenant", to_supplier: "Supplier", to_manager: "Manager",
  addService: "Add service", serviceId: "Service id (a-z, 0-9, -)", labelEl: "Greek name", labelEn: "English name", category: "Category", excludeManager: "Exclude the manager's unit",
  exclusionUnits: "Exclude units", exclusionReason: "Reason for exclusion", addRule: "Add dated rule version", effectiveFrom: "Effective from (YYYY-MM-DD)", addedOk: "Saved.",
  ledgerTitle: "Ledger and audit", trial: "Trial balance", balanced: "Balanced", reconcileOk: "Reconciliation passed", reconcileBad: "Reconciliation problems", journalCount: "Journal entries",
  auditTitle: "Audit history", denied: "Denied", okOutcome: "OK", debit: "Debit", creditCol: "Credit", account: "Account",
  resetDemo: "Reset demo data", resetConfirm: "Delete all local demo changes and restore the seed data?", statusTitle: "Status",
  statusText: "Building360 Intelligence V4.0 RC2 demo. Local only, synthetic data, no real payments, no external services. Saved data is encrypted on this device.",
  gapsTitle: "Known gaps", gap1: "No generated PDF file yet: use Print to save as PDF.", gap2: "Sign-in runs on this device only. There is no server: a production deployment needs the same checks on a server.",
  gap3: "Data is encrypted in this browser with a device key. It does not sync between devices and is lost if the browser profile is deleted.", gap4: "AI, payment providers, Home Assistant and MQTT are simulated. No server or sync in this build.",
  communityTitle: "Community", communityEmpty: "No messages yet.", communityNext: "Messaging is not available in this demo build.",
  modeRefused: "The app refuses to start in an unsupported mode.",
} as const;
type Base = { [K in keyof typeof en]: string };
export type Messages = Base & MessagesRc1 & MessagesRc2 & MessagesRc3 & MessagesEnt & MessagesO5 & typeof elConnect & typeof elResidents;
/** Compile-time guard: an RC1 key must never silently override a base key (this once renamed "Publish month"). */
type Overlap = Extract<keyof Base, keyof MessagesRc1> | Extract<keyof Base | keyof MessagesRc1, keyof MessagesRc2> | Extract<keyof Base | keyof MessagesRc1 | keyof MessagesRc2, keyof MessagesRc3> | Extract<keyof Base | keyof MessagesRc1 | keyof MessagesRc2 | keyof MessagesRc3, keyof MessagesEnt> | Extract<keyof Base | keyof MessagesRc1 | keyof MessagesRc2 | keyof MessagesRc3 | keyof MessagesEnt, keyof MessagesO5>;
export const NO_KEY_OVERLAP: [Overlap] extends [never] ? true : Overlap = true;

const el: Base = {
  skip: "Μετάβαση στο περιεχόμενο", appName: "Building360",
  demoBanner: "ΜΟΝΟ ΔΟΚΙΜΑΣΤΙΚΗ ΕΚΔΟΣΗ: συνθετικά δεδομένα. Δεν υπάρχουν πραγματικές εγγραφές ή πληρωμές.",
  language: "Γλώσσα", nav: "Κύρια πλοήγηση", persona: "Ρόλος επίδειξης (όχι σύνδεση)",
  personaNote: "Η αλλαγή ρόλου δείχνει τι βλέπει κάθε ρόλος. Δεν είναι ταυτοποίηση χρήστη.",
  tabHome: "Αρχική", tabBills: "Λογαριασμοί", tabCommunity: "Κοινότητα", tabMore: "Περισσότερα",
  error: "Δεν έγινε", cancel: "Ακύρωση", confirm: "Επιβεβαίωση", total: "Σύνολο", unit: "Κατοικία", month: "Μήνας", amount: "Ποσό (EUR)",
  reference: "Αιτιολογία ή σημείωση", method: "Τρόπος", reason: "Λόγος", print: "Εκτύπωση ή αποθήκευση ως PDF", none: "Κανένα", date: "Ημερομηνία", status: "Κατάσταση",
  role_platform_ops: "Διαχειριστής πλατφόρμας", role_org_admin: "Διαχειριστής οργανισμού", role_manager: "Διαχειριστής", role_deputy: "Αναπληρωτής",
  role_treasurer: "Ταμίας", role_auditor: "Ελεγκτής", role_owner: "Ιδιοκτήτης", role_tenant: "Ενοικιαστής", role_contractor: "Συνεργείο", role_committee_voter: "Μέλος επιτροπής",
  homeTitle: "Επισκόπηση", yourBalance: "Το υπόλοιπό σας", owed: "Οφειλή", credit: "Πίστωση", settled: "Δεν υπάρχει οφειλή.",
  managerNow: "Διαχειριστής τώρα", managerNext: "Επόμενος διαχειριστής", billed: "Χρεώσεις", collected: "Εισπράξεις", outstanding: "Οφειλές", periods: "Εκδομένοι μήνες",
  unitBalances: "Υπόλοιπο ανά κατοικία", draftsWaiting: "Προσχέδια δαπανών σε αναμονή", aggregateOnly: "Βλέπετε μόνο συνολικά ποσά, ποτέ την οφειλή μιας κατοικίας.",
  noAccess: "Αυτός ο ρόλος δεν έχει οικονομικές οθόνες. Δεν υπάρχει κάτι να εμφανιστεί.", contractorNote: "Οι εντολές εργασίας σας βρίσκονται στη Συντήρηση.",
  opsNote: "Οι διαχειριστές πλατφόρμας δεν έχουν πρόσβαση στα οικονομικά της πολυκατοικίας.",
  billsTitle: "Λογαριασμοί", subExpenses: "Δαπάνες", subPublish: "Προεπισκόπηση και έκδοση", subStatements: "Καταστάσεις", subPayments: "Πληρωμές και αποδείξεις",
  genRecurring: "Δημιουργία επαναλαμβανόμενων δαπανών του μήνα", generated: "Δημιουργήθηκαν επαναλαμβανόμενες δαπάνες", newExpense: "Νέα έκτακτη δαπάνη",
  service: "Υπηρεσία", description: "Περιγραφή", evidence: "Τιμολόγιο ή απόφαση", expenseDate: "Ημερομηνία δαπάνης", addDraft: "Προσθήκη προσχεδίου",
  draftsEmpty: "Δεν υπάρχουν δαπάνες αυτό τον μήνα.", remove: "Διαγραφή προσχεδίου", statusDraft: "Προσχέδιο", statusPublished: "Εκδόθηκε",
  amountInvalid: "Γράψτε ποσό όπως 12, 12.5 ή 12,50 (χωρίς διαχωριστικό χιλιάδων).",
  preview: "Προεπισκόπηση", previewTitle: "Προεπισκόπηση", dueDate: "Ημερομηνία λήξης", perUnit: "Ποσό ανά κατοικία", exemptions: "Εξαιρέσεις", publish: "Έκδοση μήνα",
  confirmPublish: "Να εκδοθεί ο μήνας; Οι εκδομένες χρεώσεις διορθώνονται μόνο με αντιλογισμό ή προσαρμογή.", publishedOk: "Ο μήνας εκδόθηκε.",
  previewFirst: "Κάντε πρώτα προεπισκόπηση. Η έκδοση γίνεται μόνο για την προεπισκόπηση που ελέγξατε.", monthLocked: "Ο μήνας έχει ήδη εκδοθεί.",
  statementTitle: "Μηνιαία κατάσταση", previousBalance: "Προηγούμενο υπόλοιπο", periodTotal: "Τρέχων μήνας", paid: "Πληρωμένο", totalDue: "Σύνολο οφειλής", creditLabel: "Πίστωση λογαριασμού",
  exemptManager: "Εξαίρεση: αμοιβή διαχειριστή (θητεία {id})", rounding: "στρογγυλοποίηση {amount}", noLines: "Δεν υπάρχουν χρεώσεις αυτό τον μήνα.",
  st_open: "Ανοιχτό", st_partial: "Μερικώς πληρωμένο", st_paid: "Πληρωμένο", st_reversed: "Αντιλογίστηκε", st_exempt: "Εξαίρεση",
  recordPayment: "Καταχώριση πληρωμής", bank: "Τράπεζα", cash: "Μετρητά", credit_method: "Εφαρμογή πίστωσης", recorded: "Η πληρωμή καταχωρίστηκε", receiptTitle: "Απόδειξη",
  settle_full: "Εξοφλήθηκε πλήρως", settle_partial: "Μερική πληρωμή, παραμένει υπόλοιπο", settle_credit: "Προκαταβολή",
  unapplied: "Έμεινε ως πίστωση", balanceAfter: "Υπόλοιπο μετά την πληρωμή", applyCredit: "Εφαρμογή πίστωσης στις ανοιχτές χρεώσεις", reversePayment: "Αντιλογισμός πληρωμής", voided: "Αντιλογίστηκε",
  noPayments: "Δεν υπάρχουν πληρωμές.", receipts: "Αποδείξεις και πληρωμές", allocatedTo: "Εφαρμόστηκε σε",
  servicesTitle: "Υπηρεσίες και κανόνες", enabled: "Ενεργή", disabled: "Ανενεργή", enable: "Ενεργοποίηση", disable: "Απενεργοποίηση", currentRule: "Τρέχων κανόνας",
  from: "από", split_equal: "Ισόποση", split_shares: "Κατά χιλιοστά", split_mixed: "Μικτή 50% ισόποση, 50% κατά χιλιοστά", payer: "Πληρώνει", payableTo: "Πληρωτέο σε",
  payer_owner: "Ιδιοκτήτης", payer_tenant: "Ενοικιαστής", to_supplier: "Προμηθευτής", to_manager: "Διαχειριστής",
  addService: "Προσθήκη υπηρεσίας", serviceId: "Κωδικός (a-z, 0-9, -)", labelEl: "Ελληνική ονομασία", labelEn: "Αγγλική ονομασία", category: "Κατηγορία", excludeManager: "Εξαίρεση της κατοικίας του διαχειριστή",
  exclusionUnits: "Εξαίρεση κατοικιών", exclusionReason: "Λόγος εξαίρεσης", addRule: "Προσθήκη κανόνα με ημερομηνία", effectiveFrom: "Ισχύει από (ΕΕΕΕ-ΜΜ-ΗΗ)", addedOk: "Αποθηκεύτηκε.",
  ledgerTitle: "Καθολικό και έλεγχος", trial: "Ισοζύγιο", balanced: "Ισοσκελισμένο", reconcileOk: "Η συμφωνία πέρασε", reconcileBad: "Προβλήματα συμφωνίας", journalCount: "Εγγραφές ημερολογίου",
  auditTitle: "Ιστορικό ελέγχου", denied: "Απορρίφθηκε", okOutcome: "Εντάξει", debit: "Χρέωση", creditCol: "Πίστωση", account: "Λογαριασμός",
  resetDemo: "Επαναφορά δεδομένων επίδειξης", resetConfirm: "Να διαγραφούν όλες οι τοπικές αλλαγές και να επανέλθουν τα αρχικά δεδομένα;", statusTitle: "Κατάσταση",
  statusText: "Επίδειξη Building360 Intelligence V4.0 RC2. Μόνο τοπικά, συνθετικά δεδομένα, χωρίς πραγματικές πληρωμές ή εξωτερικές υπηρεσίες. Τα αποθηκευμένα δεδομένα είναι κρυπτογραφημένα σε αυτή τη συσκευή.",
  gapsTitle: "Γνωστά κενά", gap1: "Δεν υπάρχει αρχείο PDF που να δημιουργείται: χρησιμοποιήστε Εκτύπωση και αποθήκευση ως PDF.", gap2: "Η σύνδεση λειτουργεί μόνο σε αυτή τη συσκευή. Δεν υπάρχει διακομιστής: μια πραγματική εγκατάσταση θέλει τους ίδιους ελέγχους σε διακομιστή.",
  gap3: "Τα δεδομένα είναι κρυπτογραφημένα σε αυτό το πρόγραμμα περιήγησης με κλειδί συσκευής. Δεν συγχρονίζονται μεταξύ συσκευών και χάνονται αν διαγραφεί το προφίλ του προγράμματος περιήγησης.", gap4: "Η τεχνητή νοημοσύνη, οι πάροχοι πληρωμών, το Home Assistant και το MQTT είναι προσομοιώσεις. Δεν υπάρχει διακομιστής ή συγχρονισμός σε αυτή την έκδοση.",
  communityTitle: "Κοινότητα", communityEmpty: "Δεν υπάρχουν μηνύματα ακόμη.", communityNext: "Η επικοινωνία δεν είναι διαθέσιμη σε αυτή τη δοκιμαστική έκδοση.",
  modeRefused: "Η εφαρμογή αρνείται να ξεκινήσει σε μη υποστηριζόμενη λειτουργία.",
};
export const messages: Record<Locale, Messages> = { el: { ...el, ...elRc1, ...elRc2, ...elRc3, ...elEnt, ...elO5, ...elConnect, ...elResidents }, en: { ...en, ...enRc1, ...enRc2, ...enRc3, ...enEnt, ...enO5, ...enConnect, ...enResidents } };
export const intlLocale: Record<Locale, string> = { el: "el-GR", en: "en-IE" };
export const fmt = (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? "");

export function detectLocale(languages: readonly string[]): Locale {
  return languages.some((l) => l.toLowerCase().startsWith("en")) && !languages.some((l) => l.toLowerCase().startsWith("el")) ? "en" : "el";
}
