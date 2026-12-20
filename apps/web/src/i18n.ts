export type Locale = "el" | "en";
export const LOCALES: readonly Locale[] = ["el", "en"];

export interface Messages {
  skip: string; appName: string; demoBanner: string; language: string; nav: string;
  tabHome: string; tabBills: string; tabCommunity: string; tabMore: string;
  homeTitle: string; managerNow: string; managerNext: string; term: string; until: string; exclusive: string;
  unitsTitle: string;
  billsTitle: string; billsNote: string; exempt: string; total: string;
  communityTitle: string; communityEmpty: string; communityNext: string;
  moreTitle: string; moreStatus: string; moreNotDone: string;
  modeRefused: string;
}

export const messages: Record<Locale, Messages> = {
  el: {
    skip: "Μετάβαση στο περιεχόμενο", appName: "Building360",
    demoBanner: "ΜΟΝΟ ΔΟΚΙΜΑΣΤΙΚΗ ΕΚΔΟΣΗ: συνθετικά δεδομένα. Δεν υπάρχουν πραγματικές εγγραφές ή πληρωμές.",
    language: "Γλώσσα", nav: "Κύρια πλοήγηση",
    tabHome: "Αρχική", tabBills: "Λογαριασμοί", tabCommunity: "Κοινότητα", tabMore: "Περισσότερα",
    homeTitle: "Τι χρειάζεται ενέργεια", managerNow: "Διαχειριστής τώρα", managerNext: "Επόμενος διαχειριστής",
    term: "Θητεία", until: "έως", exclusive: "(μη συμπεριλαμβανομένης)",
    unitsTitle: "Οι 8 κατοικίες",
    billsTitle: "Μηνιαία αμοιβή διαχειριστή",
    billsNote: "Τιμές αναφοράς από τις προδιαγραφές (Python reference). Η εφαρμογή δεν υπολογίζει ακόμη ποσά.",
    exempt: "Εξαιρείται (διαχειριστής)", total: "Σύνολο",
    communityTitle: "Κοινότητα", communityEmpty: "Δεν υπάρχουν μηνύματα ακόμη.",
    communityNext: "Η επικοινωνία δεν είναι διαθέσιμη σε αυτή τη δοκιμαστική έκδοση.",
    moreTitle: "Περισσότερα", moreStatus: "Κατάσταση: μόνο demo (P0). Τίποτα δεν λειτουργεί ως παραγωγική εφαρμογή.",
    moreNotDone: "Δεν έχουν υλοποιηθεί: υπολογισμός κατανομής, πληρωμές, αποδείξεις PDF, είσοδος χρηστών, αποθήκευση δεδομένων.",
    modeRefused: "Η εφαρμογή αρνείται να ξεκινήσει σε μη υποστηριζόμενη λειτουργία.",
  },
  en: {
    skip: "Skip to content", appName: "Building360",
    demoBanner: "DEMO ONLY: synthetic data. There are no real records or payments.",
    language: "Language", nav: "Main navigation",
    tabHome: "Home", tabBills: "Bills", tabCommunity: "Community", tabMore: "More",
    homeTitle: "What needs action", managerNow: "Current manager", managerNext: "Next manager",
    term: "Term", until: "until", exclusive: "(exclusive)",
    unitsTitle: "The 8 houses",
    billsTitle: "Monthly manager fee",
    billsNote: "Reference values from the spec (Python reference). The app does not calculate amounts yet.",
    exempt: "Exempt (manager)", total: "Total",
    communityTitle: "Community", communityEmpty: "No messages yet.",
    communityNext: "Messaging is not available in this demo build.",
    moreTitle: "More", moreStatus: "Status: demo only (P0). Nothing here works as a production application.",
    moreNotDone: "Not implemented: allocation calculation, payments, PDF receipts, sign-in, data storage.",
    modeRefused: "The app refuses to start in an unsupported mode.",
  },
};

export const intlLocale: Record<Locale, string> = { el: "el-GR", en: "en-IE" };

export function detectLocale(languages: readonly string[]): Locale {
  return languages.some((l) => l.toLowerCase().startsWith("en")) && !languages.some((l) => l.toLowerCase().startsWith("el")) ? "en" : "el";
}
