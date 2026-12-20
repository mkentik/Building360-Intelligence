import { Book, Portfolio, Subscription, type OrgState, type SubState } from "@b360/domain";
import { DEMO_NOW } from "./seed";
import { WORKSPACES, modsFor, seedWorkspace, type Mods, type WorkspaceData, type WorkspaceId } from "./workspaces";

const KEY = (id: WorkspaceId) => `b360-rc1-${id}`;
const WS_KEY = "b360-rc1-workspace";
type Storage_ = Pick<Storage, "getItem" | "setItem" | "removeItem">;
interface Saved { v: 2; books: unknown[]; sub: SubState; org?: OrgState }

export interface DemoStore {
  book(): Book;
  books(): Book[];
  mods(): Mods;
  workspace(): WorkspaceId;
  buildingIndex(): number;
  sub(): Subscription;
  portfolio(): Portfolio | null;
  setWorkspace(id: WorkspaceId): void;
  setBuilding(i: number): void;
  /** Persist and re-render after a change outside a Book (plan, usage, organisation state). */
  touch(): void;
  subscribe(fn: () => void): () => void;
  version(): number;
  reset(): void;
}

/**
 * Local-only persistence of synthetic demo data, one entry per workspace.
 * Unencrypted browser storage: never use it for real records. A tampered snapshot fails closed
 * (Book.restore verifies the journal) and the workspace is re-seeded.
 */
export function createDemoStore(storage: Storage_ | null = null, clock: () => string = () => DEMO_NOW): DemoStore {
  let version = 0;
  const listeners = new Set<() => void>();
  let offs: (() => void)[] = [];
  let data: WorkspaceData;
  let active = 0;
  let mods: Mods;
  let sub: Subscription;
  let portfolio: Portfolio | null = null;
  const emit = () => { version += 1; for (const l of listeners) l(); };
  const save = () => {
    try {
      const s: Saved = { v: 2, books: data.books.map((b) => b.snapshot()), sub: data.sub, ...(data.org ? { org: data.org } : {}) };
      storage?.setItem(KEY(data.id), JSON.stringify(s));
      storage?.setItem(WS_KEY, data.id);
    } catch { /* storage full or blocked: keep working in memory */ }
  };
  const load = (id: WorkspaceId): WorkspaceData => {
    try {
      const raw = storage?.getItem(KEY(id));
      if (raw) {
        const s = JSON.parse(raw) as Saved;
        if (s.v === 2 && Array.isArray(s.books) && s.books.length > 0) {
          return { id, books: s.books.map((b) => Book.restore(b as Parameters<typeof Book.restore>[0], clock)), sub: s.sub, ...(s.org ? { org: s.org } : {}) };
        }
      }
    } catch { /* fail closed: re-seed */ }
    return seedWorkspace(id, clock);
  };
  const attach = (d: WorkspaceData) => {
    for (const o of offs) o();
    data = d;
    active = 0;
    offs = d.books.map((b) => b.subscribe(() => { save(); emit(); }));
    mods = modsFor(d.books[0] as Book);
    sub = new Subscription(d.sub, clock);
    portfolio = null;
    if (d.org) {
      portfolio = new Portfolio(d.org, clock);
      for (const b of d.books) portfolio.attach(b);
    }
  };
  let first: WorkspaceId = "houses";
  try { const w = storage?.getItem(WS_KEY); if (w && (WORKSPACES as readonly string[]).includes(w)) first = w as WorkspaceId; } catch { /* ignore */ }
  attach(load(first));
  return {
    book: () => data.books[active] as Book,
    books: () => data.books,
    mods: () => mods,
    workspace: () => data.id,
    buildingIndex: () => active,
    sub: () => sub,
    portfolio: () => portfolio,
    setWorkspace(id) {
      if (id === data.id) return;
      attach(load(id));
      save();
      emit();
    },
    setBuilding(i) {
      if (i < 0 || i >= data.books.length || i === active) return;
      active = i;
      mods = modsFor(data.books[i] as Book);
      emit();
    },
    touch() { save(); emit(); },
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    version: () => version,
    reset() {
      try { storage?.removeItem(KEY(data.id)); } catch { /* ignore */ }
      attach(seedWorkspace(data.id, clock));
      emit();
    },
  };
}
