import { Book } from "@b360/domain";
import { DEMO_NOW, createDemoBook } from "./seed";

const KEY = "b360-demo-book-v1";
export interface DemoStore {
  book(): Book;
  subscribe(fn: () => void): () => void;
  version(): number;
  reset(): void;
}
/** Local-only persistence of synthetic demo data. Unencrypted: never use for real records. */
export function createDemoStore(storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null = null): DemoStore {
  const clock = () => DEMO_NOW;
  let version = 0;
  const listeners = new Set<() => void>();
  let off: () => void = () => undefined;
  let book: Book;
  const emit = () => { version += 1; for (const l of listeners) l(); };
  const attach = (b: Book) => {
    off();
    book = b;
    off = b.subscribe(() => {
      try { storage?.setItem(KEY, JSON.stringify(b.snapshot())); } catch { /* storage full or blocked: keep working in memory */ }
      emit();
    });
  };
  let initial: Book | null = null;
  try {
    const raw = storage?.getItem(KEY);
    if (raw) initial = Book.restore(JSON.parse(raw), clock); // fails closed on tampered history
  } catch { initial = null; }
  attach(initial ?? createDemoBook(clock));
  return {
    book: () => book,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    version: () => version,
    reset() { try { storage?.removeItem(KEY); } catch { /* ignore */ } attach(createDemoBook(clock)); emit(); },
  };
}
