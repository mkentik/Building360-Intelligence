import { Subscription, type Book, type BookState, type Portfolio, type Role } from "@b360/domain";
import type { AppStore, Bound, BookingsView, Declaration, Inbox, Invitation, ProdAdmin, ReminderSent, ResidentAnnouncement, ResidentReminder, Residents, StoreStatus } from "./appStore";
import { BackendError, type AdminBackend, type AccessInfo, type AuthResult, type Backend, type MembershipRow, type Message, type StatementRow } from "./backend";
import type { Mods } from "./mods";
import { ConnectClient } from "./connectClient";
import type { SocketLike } from "./realtime";
import type { Persona } from "./seed";

const ROLES: readonly string[] = ["platform_ops", "org_admin", "manager", "deputy", "treasurer", "auditor", "owner", "tenant", "contractor", "committee_voter"];
/** Same lists as the server (b360.read_roles / b360.write_roles). The server decides; this only avoids useless calls. */
const READ_ROLES: readonly string[] = ["org_admin", "manager", "deputy", "treasurer", "auditor"];
const WRITE_ROLES: readonly string[] = ["org_admin", "manager", "deputy", "treasurer"];
const IDLE_MS = 30 * 60 * 1000;
const MAX_MS = 12 * 60 * 60 * 1000;

export interface ProductionOptions {
  backend: Backend;
  /** Milliseconds since 1970. Tests inject a fake clock. */
  now?: () => number;
  /** How often to look for a newer version written by another device. 0 turns it off. */
  pollMs?: number;
  /** Makes occupancy invite codes. Must be unguessable. */
  inviteCode?: () => string;
  /** Encrypted storage for unsent Connect messages. */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  /** Stops push on this device at sign-out. Not called when the idle limit ends the session: a phone in a pocket keeps its notifications. */
  leaveDevice?: (remove: (endpoint: string) => Promise<void>) => Promise<void>;
  /** Opens the Realtime socket. Tests inject a fake; null turns Realtime off (polling stays). */
  socket?: ((url: string) => SocketLike) | null;
}
export interface ProductionStore extends AppStore {
  readonly kind: "production";
  /** Look for a newer version on the server now (the timer calls this too). */
  sync(): Promise<void>;
  /** Resolves when every queued save has finished. */
  settled(): Promise<void>;
  /** True while a change waits for the server. */
  saving(): boolean;
}

interface Slot { orgId: string; buildingId: string; name: string; book: Book | null; version: number; committed: string | null; writable: boolean; members: MembershipRow[]; dirty: boolean; gen: number }

const isoNow = () => new Date().toISOString();

/**
 * The production store. Tokens and the ledger live in memory only, so closing the tab signs out.
 * The only text on disk is the queue of unsent Connect messages, encrypted (secureStorage).
 * Roles come from the server (memberships), every save goes through `commit_book`, and a refused or failed save is undone on
 * this device. When the server cannot be reached the store reports "unavailable" and the UI shows no data.
 */
export function createProductionStore(opts: ProductionOptions): ProductionStore {
  const { backend } = opts;
  const nowMs = opts.now ?? (() => Date.now());
  const inviteCode = opts.inviteCode;
  /** Loaded at the first sign-in of a person with a ledger. */
  let ledger: typeof import("./ledger") | null = null;
  const L = () => { if (!ledger) throw new BackendError("NO_BOOK"); return ledger; };
  const pollMs = opts.pollMs ?? 15000;
  const clock = () => (opts.now ? new Date(nowMs()).toISOString() : isoNow());
  let version = 0;
  const listeners = new Set<() => void>();
  const emit = () => { version += 1; for (const l of listeners) l(); };

  let auth: AuthResult | null = null;
  /** True while the sign-in still loads. The screens then see no session, so they never draw a half-loaded state. */
  let entering = false;
  let signedAt = 0;
  let lastActive = 0;
  let timedOut = false;
  let access: AccessInfo | null = null;
  let operator = false;
  let slots: Slot[] = [];
  let active = 0;
  let phase: StoreStatus = "ready";
  let note: { code: string } | null = null;
  let enroll: { token: string; factorId: string } | null = null;
  let mods: Mods | null = null;
  let sub: Subscription | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let queue: Promise<void> = Promise.resolve();
  let pending = 0;
  let offs: (() => void)[] = [];
  let guarded = new WeakSet<Book>();
  // Resident mode: the user holds only owner or tenant roles. There is no ledger on this device, only messages and own statements.
  type Place = { orgId: string; buildingId: string; name: string; units: string[] };
  let resident: Place | null = null;
  /** Every building where a resident or contractor has access. One is open at a time. */
  let places: Place[] = [];
  let msgs: Message[] = [];
  let stmts: StatementRow[] = [];
  let inboxError: string | null = null;
  let inboxKey = "";
  let conn: ConnectClient | null = null;
  let connKey = "";
  /** An invitation code that waits for the end of the sign-in. In memory only. */
  let invited: string | null = null;

  const live = (): boolean => auth !== null && nowMs() - lastActive <= IDLE_MS && nowMs() - signedAt <= MAX_MS;
  const token = async (): Promise<string> => {
    if (!auth) throw new BackendError("SESSION_INVALID");
    if (auth.expiresAt - nowMs() / 1000 < 90) {
      const r = await backend.refresh(auth.refreshToken);
      if (r.aal !== "aal2") throw new BackendError("SESSION_INVALID", "the refreshed session lost its second step");
      auth = r;
    }
    return auth.accessToken;
  };
  const clear = (): void => {
    conn?.stop(); conn = null; connKey = "";
    if (timer) { clearInterval(timer); timer = null; }
    for (const o of offs) o();
    offs = []; guarded = new WeakSet<Book>(); slots = []; resident = null; places = []; msgs = []; stmts = []; inboxError = null; inboxKey = ""; access = null; operator = false; auth = null; enroll = null; mods = null; sub = null; active = 0; pending = 0; queue = Promise.resolve(); phase = "ready";
  };
  const bookFrom = (s: Slot, snapshot: unknown, members: MembershipRow[]): Book => {
    const state = snapshot as BookState;
    const memberships = members.filter((m) => ROLES.includes(m.role)).map((m) => ({
      id: m.id, userId: m.userId ?? "", orgId: s.orgId, buildingId: s.buildingId, role: m.role as Role, validFrom: m.validFrom,
      ...(m.validTo ? { validTo: m.validTo } : {}), ...(m.unit ? { unit: m.unit } : {}),
    }));
    return L().Book.restore({ ...state, memberships }, clock);
  };
  const stripped = (b: Book): string => JSON.stringify({ ...b.snapshot(), memberships: [] });

  const loadSlot = async (s: Slot): Promise<void> => {
    const r = await backend.loadBook(await token(), s.orgId, s.buildingId);
    s.members = r.memberships;
    s.version = r.version;
    s.dirty = false;
    if (r.snapshot === null) { s.book = null; s.committed = null; return; }
    const book = bookFrom(s, r.snapshot, r.memberships);
    s.book = book;
    s.committed = stripped(book); // the book's own canonical form, so an untouched book is never mistaken for an unsaved change
  };
  const wireAll = (): void => {
    for (const o of offs) o();
    offs = [];
    // Buildings with a ledger come first, so a position in books() is also a position here, and a building without one is never the open one.
    const was = slots[active];
    slots = [...slots.filter((x) => x.book), ...slots.filter((x) => !x.book)];
    active = was?.book ? slots.indexOf(was) : 0;
    const first = slots[active]?.book ?? slots.find((x) => x.book)?.book ?? null;
    for (const s of slots) {
      if (!s.book) continue;
      const b = s.book;
      if (!guarded.has(b)) { // a guard can be set once per book
        b.setAccessGuard((u) => live() && auth !== null && u === auth.userId);
        if (sub) { const p = sub; b.setEntitlementGuard((f) => p.entitled(f)); }
        guarded.add(b);
      }
      offs.push(b.subscribe(() => { if (s.writable) { s.dirty = true; s.gen += 1; enqueue(s); } emit(); }));
    }
    const cur = slots[active]?.book ?? first;
    mods = cur ? L().modsFor(cur, inviteCode, (n) => { if (sub) sub.checkUnits(n, slots.length); }) : null;
  };

  const scope = (): { orgId: string; buildingId: string } | null => {
    if (resident) return resident;
    const s = slots[active];
    return s ? { orgId: s.orgId, buildingId: s.buildingId } : null;
  };
  /** Keeps one Connect client for the active building. */
  const wireConnect = (): void => {
    const sc = scope();
    const key = auth && sc && backend.connect ? `${auth.userId}/${sc.orgId}/${sc.buildingId}` : "";
    if (key === connKey) return;
    conn?.stop(); conn = null; connKey = key;
    if (!auth || !sc || !backend.connect) return;
    const c = new ConnectClient({
      backend: backend.connect, token, userId: auth.userId, orgId: sc.orgId, buildingId: sc.buildingId, storage: opts.storage ?? null, changed: emit,
      ended: () => { if (auth) { clear(); emit(); } }, ...(opts.socket === undefined ? {} : { socket: opts.socket }), ...(opts.now ? { now: clock } : {}),
    });
    conn = c;
    void c.start();
  };
  /** Loads new messages (and own statements for residents). Returns true when something changed. */
  const refreshInbox = async (): Promise<boolean> => {
    const sc = scope();
    if (!sc || !live()) return false;
    const key = `${sc.orgId}/${sc.buildingId}`;
    if (key !== inboxKey) { msgs = []; stmts = []; inboxKey = key; }
    const t = await token();
    const last = msgs.reduce((m, x) => Math.max(m, x.id), 0);
    if (resident && resident.units.length === 0) return false; // a contractor has channels only, no building threads
    const fresh = await backend.listMessages(t, sc.orgId, sc.buildingId, last);
    let changed = fresh.length > 0;
    if (fresh.length > 0) msgs = [...msgs, ...fresh];
    if (resident) { const next = await backend.myStatements(t, sc.orgId, sc.buildingId); if (JSON.stringify(next) !== JSON.stringify(stmts)) { stmts = next; changed = true; } }
    inboxError = null;
    return changed;
  };
  const guardInbox = async <T,>(fn: () => Promise<T>): Promise<T> => {
    try { const r = await fn(); inboxError = null; return r; } catch (e) {
      const code = e instanceof BackendError ? e.code : "UNAVAILABLE";
      inboxError = code;
      if (code === "SESSION_INVALID") { clear(); emit(); } else if (code === "UNAVAILABLE") { phase = "unavailable"; emit(); void conn?.sync().catch(() => undefined); } else emit();
      throw e;
    }
  };

  const fail = (e: unknown): void => {
    const code = e instanceof BackendError ? e.code : "UNAVAILABLE";
    if (code === "SESSION_INVALID") { clear(); emit(); return; }
    if (code === "UNAVAILABLE") { phase = "unavailable"; emit(); void conn?.sync().catch(() => undefined); return; }
    note = { code }; emit();
  };
  /** Undo a change the server did not accept: go back to the last version the server holds. */
  const revert = async (s: Slot): Promise<void> => {
    try { await loadSlot(s); } catch (e) { fail(e); return; }
    wireAll(); emit();
  };
  const commitOne = async (s: Slot): Promise<void> => {
    if (!s.book || !live() || phase === "unavailable") return;
    const now = stripped(s.book);
    if (now === s.committed) { s.dirty = false; return; }
    const gen = s.gen;
    try {
      const snap = JSON.parse(now) as unknown;
      const r = await backend.commitBook(await token(), s.orgId, s.buildingId, s.version, snap);
      s.version = r.version; s.committed = now; s.dirty = s.gen !== gen; // a change that arrived while saving stays unsaved
    } catch (e) {
      const code = e instanceof BackendError ? e.code : "UNAVAILABLE";
      if (code === "UNAVAILABLE") { phase = "unavailable"; emit(); return; }
      if (code === "SESSION_INVALID") { fail(e); return; }
      note = { code: code === "VERSION_CONFLICT" ? "VERSION_CONFLICT" : "SAVE_FAILED" };
      await revert(s);
    }
    emit();
  };
  const enqueue = (s: Slot): void => {
    pending += 1;
    queue = queue.then(() => commitOne(s)).catch(() => undefined).finally(() => { pending -= 1; emit(); });
  };

  const startPolling = (): void => {
    if (timer || pollMs <= 0) return;
    timer = setInterval(() => { void api.sync(); }, pollMs);
  };

  const finishLogin = async (a: AuthResult): Promise<{ userId: string }> => {
    if (a.aal !== "aal2") throw new BackendError("MFA_REQUIRED");
    auth = a; signedAt = nowMs(); lastActive = signedAt; timedOut = false;
    entering = true;
    try {
      if (invited !== null && backend.residents) {
        // Used or wrong codes are forgotten, so the next sign-in works without them. Without a connection the code stays for the next try.
        try { await backend.residents.rpc(a.accessToken, "invitation_accept", { p_code: invited }); invited = null; }
        catch (e) { if (!(e instanceof BackendError) || e.code !== "UNAVAILABLE") invited = null; throw e; }
      }
      access = await backend.myAccess(a.accessToken);
      if (access.userId !== a.userId) throw new BackendError("SESSION_INVALID");
      const mine = access.memberships.filter((m) => ROLES.includes(m.role));
      const readable = access.buildings.filter((b) => mine.some((m) => READ_ROLES.includes(m.role) && m.orgId === b.orgId && (m.buildingId === b.buildingId || (m.role === "org_admin" && m.buildingId === null))));
      const homes = access.memberships.filter((m) => (m.role === "owner" || m.role === "tenant") && m.buildingId !== null && m.unit);
      if (readable.length === 0 && homes.length > 0) {
        const h = homes[0] as (typeof homes)[number];
        const seen = new Set<string>();
        places = homes.flatMap((x) => {
          const k = `${x.orgId}/${x.buildingId}`;
          if (seen.has(k)) return [];
          seen.add(k);
          const b = access?.buildings.find((y) => y.orgId === x.orgId && y.buildingId === x.buildingId);
          return [{ orgId: x.orgId, buildingId: x.buildingId as string, name: b?.name ?? (x.buildingId as string), units: [...new Set(homes.filter((m) => m.orgId === x.orgId && m.buildingId === x.buildingId).map((m) => m.unit as string))] }];
        });
        resident = places.find((x) => x.orgId === h.orgId && x.buildingId === h.buildingId) as Place;
        sub = new Subscription({ ...Subscription.initial(clock()), tier: "enterprise" }, clock);
        slots = []; mods = null; active = 0; phase = "ready";
        await refreshInbox();
        wireConnect(); startPolling(); emit();
        return { userId: a.userId };
      }
      const guest = access.memberships.some((m) => m.buildingId !== null && (m.role === "contractor" || m.role === "committee_voter"));
      if (readable.length === 0 && guest && backend.connect) {
        // A contractor or an outside committee member: Connect channels only. No ledger, no statements, no threads.
        places = access.memberships.filter((m) => m.buildingId !== null && (m.role === "contractor" || m.role === "committee_voter"))
          .filter((m, i, all) => all.findIndex((x) => x.orgId === m.orgId && x.buildingId === m.buildingId) === i)
          .map((m) => ({ orgId: m.orgId, buildingId: m.buildingId as string, name: access?.buildings.find((x) => x.orgId === m.orgId && x.buildingId === m.buildingId)?.name ?? (m.buildingId as string), units: [] }));
        resident = places[0] as Place;
        sub = new Subscription({ ...Subscription.initial(clock()), tier: "enterprise" }, clock);
        slots = []; mods = null; active = 0; phase = "ready";
        wireConnect(); startPolling(); emit();
        return { userId: a.userId };
      }
      operator = false;
      if (backend.admin) { try { await backend.admin.platformListOrgs(a.accessToken); operator = true; } catch { operator = false; } } // the database decides; a refusal means "not an operator"
      const adminOrgs = mine.filter((m) => m.role === "org_admin" && m.buildingId === null);
      if (readable.length === 0 && backend.admin && (operator || adminOrgs.length > 0)) {
        // A platform operator has no building. A new company administrator has no building yet. Both get the admin screens only.
        sub = new Subscription({ ...Subscription.initial(clock()), tier: "enterprise" }, clock);
        slots = []; mods = null; active = 0; phase = "ready";
        emit();
        return { userId: a.userId };
      }
      if (readable.length === 0) throw new BackendError(mine.length > 0 ? "RESIDENT_BLOCKED" : "NO_ACCESS");
      sub = new Subscription({ ...Subscription.initial(clock()), tier: "enterprise" }, clock); // pilot: billing is off and the plan is not managed on the server
      slots = readable.map((b) => ({ orgId: b.orgId, buildingId: b.buildingId, name: b.name, book: null, version: 0, committed: null, members: [], dirty: false, gen: 0, writable: mine.some((m) => WRITE_ROLES.includes(m.role) && m.orgId === b.orgId && (m.buildingId === b.buildingId || m.buildingId === null)) }));
      ledger ??= await import("./ledger");
      await Promise.all(slots.map(loadSlot));
      active = 0;
      wireAll();
      phase = "ready";
      wireConnect();
      startPolling();
      emit();
      return { userId: a.userId };
    } catch (e) {
      const code = e instanceof BackendError ? e.code : "UNAVAILABLE";
      try { await backend.signOut(a.accessToken); } catch { /* the token expires on its own */ }
      clear(); entering = false; emit();
      throw new BackendError(code);
    } finally { entering = false; emit(); }
  };

  const api: ProductionStore = {
    kind: "production",
    book() { const b = slots[active]?.book; if (!b) throw new BackendError("NO_BOOK"); return b; },
    books: () => slots.flatMap((s) => (s.book ? [s.book] : [])),
    mods() { if (!mods) throw new BackendError("NO_BOOK"); return mods; },
    buildingIndex: () => active,
    sub() { if (!sub) throw new BackendError("NO_BOOK"); return sub; },
    portfolio: () => (null as Portfolio | null),
    adminApi(): ProdAdmin | null {
      const ad = backend.admin;
      if (!ad || !auth || !access) return null;
      const orgMap = new Map<string, boolean>();
      for (const m of access.memberships) {
        if (!WRITE_ROLES.includes(m.role)) continue;
        if (m.role === "org_admin" && m.buildingId === null) orgMap.set(m.orgId, true);
        else if (!orgMap.has(m.orgId)) orgMap.set(m.orgId, false);
      }
      const bind = <A extends unknown[], R>(f: (t: string, ...a: A) => Promise<R>) => async (...a: A): Promise<R> => f(await token(), ...a);
      const bound: Bound<AdminBackend> = {
        platformListOrgs: bind(ad.platformListOrgs.bind(ad)), platformCreateOrg: bind(ad.platformCreateOrg.bind(ad)),
        platformSetOrgStatus: bind(ad.platformSetOrgStatus.bind(ad)), platformLog: bind(ad.platformLog.bind(ad)),
        listCompany: bind(ad.listCompany.bind(ad)), createBuilding: bind(ad.createBuilding.bind(ad)),
        createComplex: bind(ad.createComplex.bind(ad)), recordSharedExpense: bind(ad.recordSharedExpense.bind(ad)),
        openShares: bind(ad.openShares.bind(ad)), reconcileComplex: bind(ad.reconcileComplex.bind(ad)),
      };
      return {
        ...bound,
        isOperator: operator,
        orgs: [...orgMap].map(([orgId, admin]) => ({ orgId, admin })),
        buildings: slots.map((s) => ({ orgId: s.orgId, buildingId: s.buildingId, name: s.name, writable: s.writable })),
        async postShare(orgId, buildingId, sh) {
          const slot = slots.find((x) => x.orgId === orgId && x.buildingId === buildingId);
          if (!slot || !slot.book || !slot.writable || !auth) throw new BackendError("NO_ACCESS");
          const day = slot.book.todayIso();
          slot.book.draftExpense(auth.userId, {
            serviceId: sh.serviceId, month: sh.month as never, amountMinor: sh.amountMinor, description: sh.description,
            evidence: `shared:${sh.sharedId}`, date: day as never, kind: "exceptional", sharedRef: { sharedId: sh.sharedId },
          });
          await queue; // the book subscription has queued the save
        },
      };
    },
    setBuilding(i) {
      if (i < 0 || i >= slots.length || i === active || !slots[i]?.book) return;
      active = i; mods = L().modsFor(slots[i]?.book as Book, inviteCode, (n) => { if (sub) sub.checkUnits(n, slots.length); }); wireConnect(); emit();
    },
    replaceBook(book) {
      const s = slots[active]; if (!s) return;
      s.book = book; wireAll();
      if (s.writable) enqueue(s);
      emit();
    },
    touch() { emit(); },
    personas(): Persona[] {
      const s = slots[active]; if (!s) return [];
      const rank = (r: string) => { const i = ["org_admin", "manager", "treasurer", "deputy", "auditor", "owner", "tenant", "committee_voter", "contractor", "platform_ops"].indexOf(r); return i < 0 ? 99 : i; };
      return s.members.filter((m) => m.userId && ROLES.includes(m.role)).sort((a, b) => rank(a.role) - rank(b.role))
        .map((m) => ({ id: m.userId as string, role: m.role as Role, ...(m.unit ? { unit: m.unit } : {}) }));
    },
    displayName(userId) { return auth && userId === auth.userId ? (auth.email || userId.slice(0, 8)) : userId.slice(0, 8); },
    session() {
      if (!auth || entering) return null;
      if (!live()) {
        // Screens call this while they draw. They get "no session" now; the state is cleared right after the draw.
        timedOut = true;
        const a = auth;
        queueMicrotask(() => { if (auth !== a) return; clear(); void backend.signOut(a.accessToken).catch(() => undefined); emit(); });
        return null;
      }
      return { userId: auth.userId };
    },
    endedByTimeout: () => timedOut,
    async signIn(userId, password, code) {
      const email = userId.trim().toLowerCase();
      const a = await backend.signInPassword(email, password);
      const verified = a.factors.find((f) => f.type === "totp" && f.status === "verified");
      if (!verified) throw new BackendError("MFA_SETUP_REQUIRED");
      if (!code?.trim()) throw new BackendError("MFA_REQUIRED");
      return finishLogin(await backend.verifyTotp(a.accessToken, verified.id, code.trim()));
    },
    signOut() {
      const t = auth?.accessToken;
      timedOut = false;
      clear(); // the screen is empty at once; the calls below run with the old token, then the server ends it
      if (t) void (async () => {
        await opts.leaveDevice?.(async (endpoint) => { await backend.connect?.rpc(t, "device_remove", { p_endpoint: endpoint }); }).catch(() => undefined);
        await backend.signOut(t).catch(() => undefined);
      })();
      emit();
    },
    activity() { if (auth && live()) lastActive = nowMs(); },
    async beginMfa(userId, password) {
      const a = await backend.signInPassword(userId.trim().toLowerCase(), password); // the password is checked again
      for (const f of a.factors) if (f.type === "totp" && f.status === "unverified") await backend.dropFactor(a.accessToken, f.id);
      const e = await backend.enrollTotp(a.accessToken);
      enroll = { token: a.accessToken, factorId: e.factorId };
      return { secret: e.secret, uri: e.uri };
    },
    async confirmMfa(_userId, code) {
      if (!enroll) throw new BackendError("SESSION_INVALID");
      const e = enroll;
      const a = await backend.verifyTotp(e.token, e.factorId, code.trim());
      enroll = null;
      await finishLogin(a);
    },
    async changePassword(userId, oldPassword, newPassword) {
      if (newPassword.length < 12 || !/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) throw new BackendError("WEAK_PASSWORD");
      const email = userId.includes("@") ? userId : auth?.email ?? "";
      await backend.signInPassword(email, oldPassword);
      await backend.updatePassword(await token(), newPassword);
      api.signOut();
    },
    status: () => phase,
    notice: () => note,
    dismiss() { note = null; emit(); },
    async retry() {
      if (!auth) { phase = "ready"; emit(); return; }
      phase = "loading"; emit();
      try { for (const s of slots) await loadSlot(s); wireAll(); phase = "ready"; } catch (e) { fail(e); }
      emit();
    },
    needsSetup() { const s = slots.find((x) => !x.book && x.writable); return s ? { name: s.name, key: `${s.orgId}-${s.buildingId}` } : null; },
    ...(backend.reconcileBook ? { async serverCheck() { const s = slots[active]; if (!s || !backend.reconcileBook) throw new BackendError("UNAVAILABLE"); await queue; return backend.reconcileBook(await token(), s.orgId, s.buildingId); } } : {}),
    async initBuilding(units: { code: string; ownerLabel: string; mil: number }[]) {
      const s = slots.find((x) => !x.book && x.writable);
      if (!s || !auth) throw new BackendError("FORBIDDEN");
      if (units.length === 0) throw new BackendError("BAD_INPUT");
      const book = L().Book.create({
        orgId: s.orgId, buildingId: s.buildingId, name: s.name, units: units.map((u) => ({ code: u.code, ownerLabel: u.ownerLabel, weights: { mil: u.mil } })), memberships: [],
      }, clock);
      const snap = JSON.stringify({ ...book.snapshot(), memberships: [] });
      try {
        const r = await backend.commitBook(await token(), s.orgId, s.buildingId, s.version, JSON.parse(snap) as unknown);
        s.version = r.version; s.committed = snap; s.dirty = false;
      } catch (e) { fail(e); throw e; }
      await loadSlot(s); wireAll(); emit();
    },
    async sync() {
      if (live() && phase === "unavailable" && conn && auth) {
        // Connect is the probe: when its call passes, the server is back and the building book is loaded again.
        await conn.sync().catch(() => undefined);
        if (conn?.state === "ready") await api.retry();
        return;
      }
      if (!live() || phase !== "ready" || pending > 0) return;
      conn?.poll();
      try {
        let changed = false;
        for (const s of slots) {
          if (s.dirty) continue; // unsaved local change: never overwrite it
          const h = await backend.bookHead(await token(), s.orgId, s.buildingId);
          if (h.version > s.version) { await loadSlot(s); changed = true; }
        }
        if (changed) wireAll();
        const inboxChanged = await refreshInbox().catch((e: unknown) => { if (e instanceof BackendError && e.code === "UNAVAILABLE") throw e; return false; });
        if (changed || inboxChanged) emit();
      } catch (e) { fail(e); }
    },
    inbox(): Inbox | null {
      if (!auth) return null;
      const sc = scope();
      if (!sc) return null;
      const s = slots[active];
      const mgmt = !resident;
      return {
        mode: mgmt ? "management" : "resident",
        placeKey: `${sc.orgId}/${sc.buildingId}`,
        places: places.map(({ orgId, buildingId, name }) => ({ orgId, buildingId, name })),
        buildingName: resident ? resident.name : s?.name ?? sc.buildingId,
        units: resident ? resident.units : s?.book?.unitCodes() ?? [],
        messages: msgs, statements: stmts, error: inboxError,
        refresh: async () => { await guardInbox(async () => { await refreshInbox(); }); emit(); },
        post: async (unit, body, emergency) => { await guardInbox(async () => { await backend.postMessage(await token(), sc.orgId, sc.buildingId, unit, body, emergency); await refreshInbox(); }); emit(); },
        publish: async (unit, period, payload) => { await guardInbox(async () => { await backend.publishStatement(await token(), sc.orgId, sc.buildingId, unit, period, payload); }); emit(); },
      };
    },
    residents(): Residents | null {
      const rb = backend.residents, sc = scope();
      if (!rb || !auth || !sc) return null;
      const place = { p_org: sc.orgId, p_building: sc.buildingId }, own = resident !== null;
      const call = async (fn: Parameters<typeof rb.rpc>[1], args: Record<string, unknown>) => rb.rpc(await token(), fn, args);
      return {
        declarations: async () => (await call(own ? "declaration_mine" : "declaration_list", place)) as Declaration[],
        declare: async (d) => { await call("declaration_add", { ...place, p_unit: d.unit, p_amount: d.amountMinor, p_paid_on: d.paidOn, p_method: d.method, p_reference: d.reference.trim() || null, p_key: d.key }); },
        withdraw: async (id) => { await call("declaration_withdraw", { p_id: id }); },
        confirm: async (id, paymentId) => {
          await queue; // the recorded payment is saved first; a refused save took it out of the book again
          const b = slots.find((x) => x.orgId === sc.orgId && x.buildingId === sc.buildingId);
          if (!b || b.dirty || !b.book?.snapshot().payments.some((p) => p.id === paymentId)) throw new BackendError("NOT_SAVED");
          await call("declaration_decide", { p_id: id, p_confirm: true, p_payment: paymentId, p_note: null });
        },
        reject: async (id, note) => { await call("declaration_decide", { p_id: id, p_confirm: false, p_payment: null, p_note: note }); },
        invitations: async () => (await call("invitation_list", place)) as Invitation[],
        invite: async (i) => (await call("invitation_create", { ...place, p_role: i.role, p_unit: i.unit, p_email: i.email, p_days: i.days })) as { id: string; code: string },
        revoke: async (id) => { await call("invitation_revoke", { p_id: id }); },
        announcements: async () => (await call("announcements_mine", place)) as ResidentAnnouncement[],
        confirmAnnouncement: async (id) => { await call("announcement_confirm", { ...place, p_id: id }); },
        announcementCounts: async () => (await call("announcements_confirmed", place)) as Record<string, { count: number; of: number }>,
        // The management may have just changed a rule or sent a reminder: the server answers from the saved book.
        bookings: async () => { await queue; return (await call("bookings_view", place)) as BookingsView; },
        book: async (b) => { await queue; await call("booking_add", { ...place, p_facility: b.facility, p_unit: b.unit, p_day: b.day, p_from: b.from, p_to: b.to, p_key: b.key }); },
        cancelBooking: async (id, note) => { await call("booking_cancel", { p_id: id, p_note: note.trim() || null }); },
        reminders: async () => (await call("reminders_mine", place)) as ResidentReminder[],
        remindersSent: async () => { await queue; return (await call("reminders_sent", place)) as ReminderSent[]; },
      };
    },
    ...(backend.residents ? { async join(code: string, email: string, password: string) {
      const r = await (backend.residents as NonNullable<typeof backend.residents>).onboard(code.trim(), email.trim().toLowerCase(), password);
      invited = code.trim();
      return r === "CREATED" ? "CREATED" as const : "EXISTS" as const;
    } } : {}),
    connect: () => (conn && conn.state !== "off" ? conn : null),
    openBuilding(orgId, buildingId) {
      if (resident) {
        const p = places.find((x) => x.orgId === orgId && x.buildingId === buildingId);
        if (!p) return false;
        if (p !== resident) { resident = p; wireConnect(); emit(); void guardInbox(refreshInbox).then(emit, () => undefined); }
        return true;
      }
      const i = slots.findIndex((s) => s.orgId === orgId && s.buildingId === buildingId && s.book);
      if (i < 0) return false;
      api.setBuilding(i);
      return true;
    },
    settled: async () => { await queue; },
    saving: () => pending > 0,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    version: () => version,
  };
  return api;
}
