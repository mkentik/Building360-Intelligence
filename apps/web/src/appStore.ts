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
  /** Production only: opens the building of a deep link. False when this person has no such building. */
  openBuilding?(orgId: string, buildingId: string): boolean;
  subscribe(fn: () => void): () => void;
  version(): number;
}
