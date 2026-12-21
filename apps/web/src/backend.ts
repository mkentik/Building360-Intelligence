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
export interface CommitResult { version: number; sha256: string }
export interface Message { id: number; unit: string | null; author: string; authorRole: string; body: string; at: string }
export interface StatementRow { unit: string; period: string; payload: Record<string, unknown>; publishedAt: string }
export interface Backend {
  listMessages(token: string, org: string, building: string, after: number): Promise<Message[]>;
  postMessage(token: string, org: string, building: string, unit: string | null, body: string): Promise<void>;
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
