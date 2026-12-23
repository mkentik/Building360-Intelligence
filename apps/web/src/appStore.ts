import type { ConnectClient } from "./connectClient";
import type { Book, PlatformAdmin, Portfolio, Subscription } from "@b360/domain";
import type { Mods } from "./mods";
import type { AdminBackend, Message, ServerCheck, StatementRow } from "./backend";
import type { Persona } from "./seed";

export type StoreKind = "demo" | "production";
/** "ready": data is loaded. "loading": waiting for the server. "unavailable": the server cannot be reached or refused the request; nothing is shown (fail closed). */
export type StoreStatus = "ready" | "loading" | "unavailable";
/** Messages and published statements of one building. Residents see only what the server lets them see. */
export interface Inbox {
  mode: "resident" | "management";
  buildingName: string;
  /** Resident or contractor: every building with access. Empty for management. */
  placeKey?: string;
  places?: { orgId: string; buildingId: string; name: string }[];
  /** Resident: own units. Management: every unit of the building. */
  units: string[];
  messages: Message[];
  statements: StatementRow[];
  /** Message or statement could not be saved or loaded; the code is stable. */
  error: string | null;
  refresh(): Promise<void>;
  post(unit: string | null, body: string, emergency?: boolean): Promise<void>;
  /** Management only: store the statement of one unit. The numbers come from the management client; the server stores them as sent. */
  publish(unit: string, period: string, payload: Record<string, unknown>): Promise<void>;
}
/** The admin calls without the token: the store adds a fresh token to each call. */
export type Bound<T> = { [K in keyof T]: T[K] extends (token: string, ...a: infer A) => infer R ? (...a: A) => R : never };
/** Production only: platform operator and company administration. The database checks every call again. */
export interface ProdAdmin extends Bound<AdminBackend> {
  /** True when the account has a platform operator row (probed once after sign-in). */
  isOperator: boolean;
  /** Companies where the user is org admin (admin true) or a manager, treasurer or deputy (admin false). */
  orgs: { orgId: string; admin: boolean }[];
  /** Buildings the user can read, with their company. */
  buildings: { orgId: string; buildingId: string; name: string; writable: boolean }[];
  /** Book.draftExpense on a building of the user, then the normal save path. Used to post one share of a shared expense. */
  postShare(orgId: string, buildingId: string, share: { sharedId: string; amountMinor: number; month: string; description: string; serviceId: string }): Promise<void>;
}
export interface Declaration { id: string; unit: string; amountMinor: number; paidOn: string; method: "bank" | "cash" | "other"; reference: string | null; status: "pending" | "confirmed" | "rejected" | "withdrawn"; paymentId: string | null; note: string | null; at: string }
export interface Invitation { id: string; role: string; unit: string | null; email: string; at: string; expiresAt: string; status: "open" | "used" | "revoked" | "expired" }
/** Payment declarations and invitations of the open building. A declaration never changes the ledger. */
export interface Residents {
  /** Resident: own declarations. Management: those of the building. */
  declarations(): Promise<Declaration[]>;
  /** The key makes a repeated call harmless. */
  declare(d: { unit: string; amountMinor: number; paidOn: string; method: Declaration["method"]; reference: string; key: string }): Promise<void>;
  withdraw(id: string): Promise<void>;
  /** Waits until the book is saved, then links the recorded payment. The server checks unit and amount again. */
  confirm(id: string, paymentId: string): Promise<void>;
  reject(id: string, note: string): Promise<void>;
  invitations(): Promise<Invitation[]>;
  /** The code is shown once. The server stores only its checksum and sends no email. */
  invite(i: { role: string; unit: string | null; email: string; days: number }): Promise<{ id: string; code: string }>;
  revoke(id: string): Promise<void>;
  /** Resident: the published announcements for this person. The server applies audience and dates. */
  announcements(): Promise<ResidentAnnouncement[]>;
  confirmAnnouncement(id: string): Promise<void>;
  /** Management: how many residents confirmed, of how many. No names. */
  announcementCounts(): Promise<Record<string, { count: number; of: number }>>;
  /** Facilities, taken times and own bookings from today on. The server hides unit and person of others from residents. */
  bookings(): Promise<BookingsView>;
  /** The key makes a repeated call harmless. */
  book(b: { facility: string; unit: string; day: string; from: number; to: number; key: string }): Promise<void>;
  /** The management gives a reason. */
  cancelBooking(id: string, note: string): Promise<void>;
  /** Resident: units with a reminder and the overdue amount of this person now. */
  reminders(): Promise<ResidentReminder[]>;
  /** Management: units that were reminded and how many people got a notice. No names. */
  remindersSent(): Promise<ReminderSent[]>;
}
export interface BookingFacility { id: string; name: string; open: number; close: number; maxHours: number; perWeek: number }
/** Whole hours of the building. `unit` is null for a booking of another unit. `inBook`: made before the server list existed, kept in the book. */
export interface BookingSlot { id: string; facility: string; day: string; from: number; to: number; unit: string | null; mine: boolean; inBook: boolean }
export interface BookingsView { today: string; facilities: BookingFacility[]; bookings: BookingSlot[]; cancelled: { id: string; facility: string; day: string; from: number; to: number; note: string | null }[] }
export interface ResidentReminder { unit: string; at: string; overdueMinor: number; since: string }
export interface ReminderSent { id: string; unit: string; at: string; people: number }
export interface ResidentAnnouncement { id: string; title: string; body: string; date: string; pinned: boolean; requireConfirm: boolean; confirmed: boolean }
/** What the screens need from a store. The demo store and the production store both implement it. */
export interface AppStore {
  readonly kind: StoreKind;
  book(): Book;
  books(): Book[];
  mods(): Mods;
  buildingIndex(): number;
  sub(): Subscription;
  portfolio(): Portfolio | null;
  /** Demo only (optional): platform administration of management companies. Production: not offered here. */
  platform?(): PlatformAdmin | null;
  /** Demo only (optional): create a management company. The platform operator never gets its financial data. */
  createCompany?(userId: string, input: { orgId: string; name: string; firstAdmin: string }): void;
  /** Demo only (optional): add a newly created building to the active company, bound to sign-in and the plan. */
  addBuilding?(book: Book): void;
  /** Production only (optional): platform and company administration backed by the server. */
  adminApi?(): ProdAdmin | null;
  setBuilding(i: number): void;
  /** Replaces the active building with a verified restored book. The caller must have checked the backup first. */
  replaceBook(book: Book): void;
  /** Persist and re-render after a change outside a Book (plan, usage, organisation state). */
  touch(): void;
  /** The users who hold a role in the active building. Demo: the synthetic personas. Production: the server memberships. */
  personas(): Persona[];
  session(): { userId: string } | null;
  endedByTimeout(): boolean;
  signIn(userId: string, password: string, code?: string): Promise<{ userId: string }>;
  signOut(): void;
  activity(): void;
  beginMfa(userId: string, password: string): Promise<{ secret: string; uri: string }>;
  confirmMfa(userId: string, code: string): void | Promise<void>;
  changePassword(userId: string, oldPassword: string, newPassword: string): Promise<void>;
  status(): StoreStatus;
  /** A problem the user must see, such as a failed save. Cleared by `dismiss`. */
  notice(): { code: string } | null;
  dismiss(): void;
  /** Name to show for a user id. Demo: the id. Production: the email for yourself, a short id for others. */
  displayName(userId: string): string;
  /** The building has no ledger yet and a manager must create it (production only). */
  needsSetup(): { name: string; key?: string } | null;
  /** Production only: the database reconciles the saved version of the active building. */
  serverCheck?(): Promise<ServerCheck>;
  initBuilding(units: { code: string; ownerLabel: string; mil: number }[]): Promise<void>;
  /** Production: try the server again after "unavailable". Demo: no-op. */
  retry(): Promise<void>;
  /** Production only. Demo: null. */
  inbox(): Inbox | null;
  /** Production only: Building360 Connect for the active building. Null in the demo and on a server without it. */
  connect?(): ConnectClient | null;
  /** Production only: payment declarations and invitations. Null in the demo and on a server without them. */
  residents?(): Residents | null;
  /**
   * Production only: an invited person makes an account. The access itself is given at the end of the next sign-in with the second step.
   * EXISTS: the email has an account already; the person signs in with it and gets the access then.
   */
  join?(code: string, email: string, password: string): Promise<"CREATED" | "EXISTS">;
  /** Production only: opens the building of a deep link. False when this person has no such building. */
  openBuilding?(orgId: string, buildingId: string): boolean;
  subscribe(fn: () => void): () => void;
  version(): number;
}
