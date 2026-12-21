import { Auth, Book, Gateway, PlatformAdmin, Portfolio, Subscription, base32Decode, totp, type AuthState, type OrgState, type PlatformState, type Session, type SubState } from "@b360/domain";
import type { AppStore } from "./appStore";
import { DEMO_NOW } from "./seed";
import { WORKSPACES, modsFor, personasFor, seedWorkspace, type Mods, type WorkspaceData, type WorkspaceId } from "./workspaces";

const KEY = (id: WorkspaceId) => `b360-rc1-${id}`;
const WS_KEY = "b360-rc1-workspace";
type Storage_ = Pick<Storage, "getItem" | "setItem" | "removeItem">;
interface Saved { v: 3; books: unknown[]; sub: SubState; org?: OrgState; auth: AuthState; platform?: PlatformState; companies?: OrgState[] }

/** Password of every synthetic demo account. Demo only: no real person or building uses it. */
export const DEMO_PASSWORD = "Demo-Passw0rd-2027";
/** Work factor of the seeded demo accounts. Accounts created by users get the full default (600,000). */
const DEMO_ITERATIONS = 100_000;
type SessionStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export interface StoreOptions {
  /** Real time, used for sessions and two-step codes. The books keep the fixed demo clock. */
  authClock?: () => string;
  /** Tab-scoped storage for the session token. */
  sessions?: SessionStore | null;
  kdfIterations?: number;
}

export interface DemoStore extends AppStore {
  readonly kind: "demo";
  workspace(): WorkspaceId;
  setWorkspace(id: WorkspaceId): void;
  /** The authentication layer of the active workspace. */
  gateway(): Gateway;
  /** Resolves when the demo accounts exist. Sign-in calls it, tests and the demo buttons wait for it. */
  ready(): Promise<void>;
  /** DEMO ONLY: the current code of a demo account, so the demo can be used without an authenticator app. */
  demoCode(userId: string): string | null;
  accountInfo(userId: string): { exists: boolean; mfa: boolean };
  reset(): void;
}

/**
 * Local-only persistence of synthetic demo data, one entry per workspace.
 * The caller passes the encrypted storage from `openSecureStorage`. Never use it for real records.
 * A tampered snapshot fails closed (Book.restore verifies the journal) and the workspace is re-seeded.
 * Every book is bound to the sign-in layer: it answers only for users with a live session.
 */
export function createDemoStore(storage: Storage_ | null = null, clock: () => string = () => DEMO_NOW, opts: StoreOptions = {}): DemoStore {
  const authClock = opts.authClock ?? (() => new Date().toISOString());
  const sessions = opts.sessions === undefined ? (typeof sessionStorage === "undefined" ? null : sessionStorage) : opts.sessions;
  const iterations = opts.kdfIterations ?? DEMO_ITERATIONS;
  let version = 0;
  const listeners = new Set<() => void>();
  let offs: (() => void)[] = [];
  let data: WorkspaceData;
  let active = 0;
  let mods: Mods;
  let sub: Subscription;
  let portfolio: Portfolio | null = null;
  let platform: PlatformAdmin | null = null;
  let platformState: PlatformState | null = null;
  let companies: OrgState[] = [];
  let loadedPlatform: { platform?: PlatformState; companies?: OrgState[] } = {};
  let authState: AuthState = Auth.initial();
  let auth: Auth;
  let gateway: Gateway;
  let token: string | null = null;
  let timedOut = false;
  let provisioning: Promise<void> | null = null;
  const epochSec = () => { const t = Date.parse(authClock()); return (t - (t % 1000)) / 1000; };
  const SESSION_KEY = (id: WorkspaceId) => `b360-session-${id}`;
  const emit = () => { version += 1; for (const l of listeners) l(); };
  const save = () => {
    try {
      const s: Saved = { v: 3, books: data.books.map((b) => b.snapshot()), sub: data.sub, auth: authState, ...(data.org ? { org: data.org } : {}), ...(platformState ? { platform: platformState, companies } : {}) };
      storage?.setItem(KEY(data.id), JSON.stringify(s));
      storage?.setItem(WS_KEY, data.id);
    } catch { /* storage full or blocked: keep working in memory */ }
  };
  let loadedAuth: AuthState | null = null;
  const load = (id: WorkspaceId): WorkspaceData => {
    loadedAuth = null;
    loadedPlatform = {};
    try {
      const raw = storage?.getItem(KEY(id));
      if (raw) {
        const s = JSON.parse(raw) as Saved | { v: 2; books: unknown[]; sub: SubState; org?: OrgState };
        if ((s.v === 3 || s.v === 2) && Array.isArray(s.books) && s.books.length > 0) {
          loadedPlatform = s.v === 3 ? { ...((s as Saved).platform ? { platform: (s as Saved).platform as PlatformState } : {}), ...((s as Saved).companies ? { companies: (s as Saved).companies as OrgState[] } : {}) } : {};
          loadedAuth = s.v === 3 && s.auth && Array.isArray(s.auth.accounts) && Array.isArray(s.auth.sessions) ? s.auth : Auth.initial();
          return { id, books: s.books.map((b) => Book.restore(b as Parameters<typeof Book.restore>[0], clock)), sub: s.sub, ...(s.org ? { org: s.org } : {}) };
        }
      }
    } catch { /* fail closed: re-seed */ }
    return seedWorkspace(id, clock);
  };
  const attach = (d: WorkspaceData) => {
    for (const o of offs) o();
    authState = loadedAuth ?? Auth.initial();
    loadedAuth = null;
    auth = new Auth(authState, authClock, { iterations });
    gateway = new Gateway(auth, () => d.books);
    provisioning = null;
    token = null;
    try { token = sessions?.getItem(SESSION_KEY(d.id)) ?? null; } catch { token = null; }
    data = d;
    sub = new Subscription(d.sub, clock);
    for (const b of d.books) { gateway.bind(b); b.setEntitlementGuard((f) => sub.entitled(f)); } // a book answers only for signed-in users and entitled features
    active = 0;
    offs = d.books.map((b) => b.subscribe(() => { save(); emit(); }));
    mods = modsFor(d.books[0] as Book, undefined, (n) => sub.checkUnits(n, d.books.length));
    portfolio = null;
    if (d.org) {
      portfolio = new Portfolio(d.org, clock);
      for (const b of d.books) portfolio.attach(b);
    }
    // Platform administration (demo): one operator, "ops". The company of this workspace is registered at once.
    platform = null; platformState = null; companies = [];
    if (d.org) {
      platformState = loadedPlatform.platform ?? { ...PlatformAdmin.initial(["coops"]), orgs: [{ orgId: d.org.orgId, name: d.org.name, firstAdmin: "coadmin", status: "active", createdAt: clock(), createdBy: "coops" }] };
      companies = loadedPlatform.companies ?? [];
      platform = new PlatformAdmin(platformState, clock);
      if (portfolio) platform.attach(portfolio);
      for (const st of companies) platform.attach(new Portfolio(st, clock));
    }
    loadedPlatform = {};
  };
  const current = (): { userId: string } | null => {
    if (!token) return null;
    const u = auth.peek(token);
    if (u) return { userId: u };
    timedOut = true;
    token = null;
    try { sessions?.removeItem(SESSION_KEY(data.id)); } catch { /* ignore */ }
    return null;
  };
  /** Demo accounts: one per persona, password DEMO_PASSWORD, two-step codes already set up for privileged roles. Created on first use. */
  const provision = (): Promise<void> => {
    if (!provisioning) {
      provisioning = (async () => {
        const todo = personasFor(data.id).filter((p) => !auth.hasAccount(p.id));
        await Promise.all(todo.map((p) => auth.register(p.id, DEMO_PASSWORD)));
        for (const p of todo) {
          if (!gateway.rolesOf(p.id).some((r) => ["platform_ops", "org_admin", "manager", "treasurer"].includes(r))) continue;
          const { secret } = await auth.beginMfa(p.id, DEMO_PASSWORD);
          auth.confirmMfa(p.id, totp(base32Decode(secret), epochSec()));
        }
        if (todo.length) save();
      })();
    }
    return provisioning;
  };
  let first: WorkspaceId = "houses";
  try { const w = storage?.getItem(WS_KEY); if (w && (WORKSPACES as readonly string[]).includes(w)) first = w as WorkspaceId; } catch { /* ignore */ }
  attach(load(first));
  return {
    kind: "demo" as const,
    personas: () => [...personasFor(data.id)],
    displayName: (userId: string) => userId,
    needsSetup: () => null,
    inbox: () => null,
    initBuilding: () => Promise.reject(new Error("the demo has no setup step")),
    status: () => "ready" as const,
    notice: () => null,
    dismiss() { /* the demo has no server errors */ },
    retry: () => Promise.resolve(),
    book: () => data.books[active] as Book,
    books: () => data.books,
    mods: () => mods,
    workspace: () => data.id,
    buildingIndex: () => active,
    sub: () => sub,
    portfolio: () => portfolio,
    platform: () => platform,
    createCompany(userId, input) {
      if (!platform) throw new Error("no platform administration here");
      const st = platform.createOrg(userId, input);
      companies.push(st);
      platform.attach(new Portfolio(st, clock));
      save(); emit();
    },
    addBuilding(book) {
      data.books.push(book); // in place: the gateway reads this array
      gateway.bind(book); book.setEntitlementGuard((f) => sub.entitled(f));
      for (const o of offs) o();
      offs = data.books.map((b) => b.subscribe(() => { save(); emit(); }));
      if (portfolio) portfolio.attach(book);
      save(); emit();
    },
    setWorkspace(id) {
      if (id === data.id) return;
      attach(load(id));
      save();
      emit();
    },
    setBuilding(i) {
      if (i < 0 || i >= data.books.length || i === active) return;
      active = i;
      mods = modsFor(data.books[i] as Book, undefined, (n) => sub.checkUnits(n, data.books.length));
      emit();
    },
    replaceBook(book) {
      data.books[active] = book; // in place: the gateway reads this array
      gateway.bind(book); book.setEntitlementGuard((f) => sub.entitled(f));
      for (const o of offs) o();
      offs = data.books.map((b) => b.subscribe(() => { save(); emit(); }));
      mods = modsFor(book, undefined, (n) => sub.checkUnits(n, data.books.length));
      if (data.org) { portfolio = new Portfolio(data.org, clock); for (const b of data.books) portfolio.attach(b); }
      save(); emit();
    },
    touch() { save(); emit(); },
    gateway: () => gateway,
    ready: () => provision(),
    session: current,
    endedByTimeout: () => timedOut,
    async signIn(userId, password, code) {
      await provision();
      const s: Session = await gateway.signIn(userId.trim().toLowerCase(), password, code?.trim() || undefined);
      token = s.id;
      timedOut = false;
      try { sessions?.setItem(SESSION_KEY(data.id), s.id); } catch { /* ignore */ }
      auth.prune();
      save(); emit();
      return { userId: s.userId };
    },
    signOut() {
      if (token) gateway.signOut(token);
      token = null;
      timedOut = false;
      try { sessions?.removeItem(SESSION_KEY(data.id)); } catch { /* ignore */ }
      save(); emit();
    },
    activity() { if (token) { try { auth.check(token); } catch { /* expired: the next render shows sign-in */ } } },
    async beginMfa(userId, password) { await provision(); return auth.beginMfa(userId.trim().toLowerCase(), password); },
    confirmMfa(userId, code) { auth.confirmMfa(userId.trim().toLowerCase(), code.trim()); save(); },
    demoCode(userId) {
      const a = authState.accounts.find((x) => x.userId === userId);
      return a?.mfaEnabled && a.mfaSecret ? totp(base32Decode(a.mfaSecret), epochSec()) : null;
    },
    async changePassword(userId, o, n) { await auth.changePassword(userId, o, n); token = null; try { sessions?.removeItem(SESSION_KEY(data.id)); } catch { /* ignore */ } save(); emit(); },
    accountInfo(userId) { return { exists: auth.hasAccount(userId), mfa: auth.mfaEnabled(userId) }; },
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    version: () => version,
    reset() {
      try { storage?.removeItem(KEY(data.id)); } catch { /* ignore */ }
      try { sessions?.removeItem(SESSION_KEY(data.id)); } catch { /* ignore */ }
      loadedAuth = null;
      attach(seedWorkspace(data.id, clock));
      emit();
    },
  };
}
