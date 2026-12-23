/** What the production store needs from a server. The real implementation is `supabaseBackend.ts`; tests use a fake. */
export class BackendError extends Error {
  constructor(readonly code: string, message?: string) { super(message ?? code); this.name = "BackendError"; }
}
export interface Factor { id: string; type: string; status: "verified" | "unverified" }
export interface AuthResult {
  accessToken: string; refreshToken: string; userId: string; email: string;
  /** Seconds since 1970. */
  expiresAt: number;
  aal: "aal1" | "aal2";
  factors: Factor[];
}
export interface MembershipRow { id: string; userId?: string; orgId: string; buildingId: string | null; role: string; unit?: string; validFrom: string; validTo?: string }
export interface AccessInfo {
  userId: string; aal: string;
  memberships: (MembershipRow & { buildingName?: string | null })[];
  buildings: { orgId: string; buildingId: string; name: string }[];
}
export interface LoadedBook { version: number; sha256: string | null; snapshot: unknown; memberships: MembershipRow[] }
export type ConnectFn = "people" | "open_direct" | "create" | "add" | "remove" | "list" | "history" | "sync" | "send" | "read" | "mute" | "block" | "report" | "reports_list" | "decide" | "search" | "attach"
  | "notifications" | "notifications_read" | "prefs_get" | "prefs_set" | "device_add" | "device_remove" | "push_key" | "stats" | "retention_get" | "retention_set";
/** Payment declarations of residents and invitations. Calls b360.<fn>; the database checks every call. */
export type ResidentFn = "declaration_add" | "declaration_mine" | "declaration_list" | "declaration_withdraw" | "declaration_decide" | "invitation_create" | "invitation_list" | "invitation_revoke" | "invitation_accept" | "announcements_mine" | "announcement_confirm" | "announcements_confirmed" | "bookings_view" | "booking_add" | "booking_cancel" | "reminders_mine" | "reminders_sent";
export interface ResidentBackend {
  rpc(token: string, fn: ResidentFn, args: Record<string, unknown>): Promise<unknown>;
  /** Makes an account for an invited person. Answers CREATED or ACCOUNT_EXISTS; everything else is a BackendError. */
  onboard(code: string, email: string, password: string): Promise<"CREATED" | "ACCOUNT_EXISTS">;
}
export interface ConnectBackend {
  /** Calls b360.connect_<fn>. The database checks the person, the second step and the membership in every call. */
  rpc(token: string, fn: ConnectFn, args: Record<string, unknown>): Promise<unknown>;
  upload(token: string, path: string, file: Blob, mime: string): Promise<void>;
  download(token: string, path: string): Promise<Blob>;
  /** Asks the server to check a stored file now. Answers "clean", "rejected" or "pending". */
  scan(id: string): Promise<string | null>;
  /** Address of the Realtime socket. It carries only "look again" hints, never text. */
  socketUrl: string;
}
export interface CommitResult { version: number; sha256: string }
export interface Message { id: number; unit: string | null; author: string; authorRole: string; body: string; at: string; priority?: "normal" | "emergency" }
export interface StatementRow { unit: string; period: string; payload: Record<string, unknown>; publishedAt: string }
export interface OrgRow { orgId: string; name: string; status: "active" | "suspended"; reason: string | null; buildings: number; members: number }
export interface PlatformLogRow { at: string; actor: string; action: string; orgId: string | null; reason: string | null }
export interface CompanyBuilding { id: string; name: string; address: { street: string; number: string; postalCode: string; city: string; country: string } | null; latMicro: number | null; lonMicro: number | null; version: number; members: number }
export interface Company { status: "active" | "suspended"; buildings: CompanyBuilding[]; complexes: { id: string; name: string; members: { building: string; weight: number }[] }[] }
export interface SharedResult { id: string; repeat: boolean; shares: Record<string, number> }
export interface OpenShare { sharedId: string; complex: string; month: string; description: string; amountMinor: number }
export interface ReconRow { id: string; month: string; amountMinor: number; sharesMinor: number; buildings: number; posted: number; balanced: boolean }
/** Platform operator, company administration, complexes and shared expenses. Every call is checked again by the database. */
export interface AdminBackend {
  platformListOrgs(token: string): Promise<OrgRow[]>;
  platformCreateOrg(token: string, name: string, firstAdminEmail: string): Promise<string>;
  platformSetOrgStatus(token: string, org: string, status: "active" | "suspended", reason: string): Promise<void>;
  platformLog(token: string): Promise<PlatformLogRow[]>;
  listCompany(token: string, org: string): Promise<Company>;
  createBuilding(token: string, org: string, id: string, name: string, address: Record<string, string>, latMicro: number | null, lonMicro: number | null): Promise<void>;
  createComplex(token: string, org: string, id: string, name: string, members: { building: string; weight: number }[]): Promise<void>;
  recordSharedExpense(token: string, org: string, complex: string, key: string, month: string, amountMinor: number, description: string): Promise<SharedResult>;
  openShares(token: string, org: string, building: string): Promise<OpenShare[]>;
  reconcileComplex(token: string, org: string, complex: string): Promise<ReconRow[]>;
}
/** The database compares the saved ledger with its charges, payments, refunds and payments out. */
export interface ServerCheck { version: number; ok: boolean; differences: { account: string; documentsMinor: number; ledgerMinor: number }[] }
export interface Backend {
  reconcileBook?(token: string, org: string, building: string): Promise<ServerCheck>;
  /** Optional so that small fakes need not implement it. The Supabase backend always has it. */
  admin?: AdminBackend;
  listMessages(token: string, org: string, building: string, after: number): Promise<Message[]>;
  postMessage(token: string, org: string, building: string, unit: string | null, body: string, emergency?: boolean): Promise<void>;
  /** Building360 Connect. Absent on a server without migration 10. */
  connect?: ConnectBackend;
  /** Absent on a server without migration 12. */
  residents?: ResidentBackend;
  myStatements(token: string, org: string, building: string): Promise<StatementRow[]>;
  publishStatement(token: string, org: string, building: string, unit: string, period: string, payload: Record<string, unknown>): Promise<void>;
  signInPassword(email: string, password: string): Promise<AuthResult>;
  refresh(refreshToken: string): Promise<AuthResult>;
  enrollTotp(token: string): Promise<{ factorId: string; secret: string; uri: string }>;
  dropFactor(token: string, factorId: string): Promise<void>;
  /** Challenge and verify a TOTP code. Returns a session at assurance level aal2. */
  verifyTotp(token: string, factorId: string, code: string): Promise<AuthResult>;
  signOut(token: string): Promise<void>;
  myAccess(token: string): Promise<AccessInfo>;
  updatePassword(token: string, password: string): Promise<void>;
  loadBook(token: string, org: string, building: string): Promise<LoadedBook>;
  bookHead(token: string, org: string, building: string): Promise<{ version: number; sha256: string | null }>;
  commitBook(token: string, org: string, building: string, expected: number, snapshot: unknown): Promise<CommitResult>;
}
