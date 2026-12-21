/**
 * Encrypted local storage for sensitive state (books, drafts, accounts, sessions).
 *
 * - AES-256-GCM, a fresh random 96-bit IV per write, the storage key name as authenticated data.
 *   A value copied under another key name, or edited, fails to decrypt.
 * - Key management: one random device key, created with `extractable: false` and kept in IndexedDB
 *   as a CryptoKey object. Page scripts and storage dumps never see the key bytes.
 * - Fails closed: with no WebCrypto or no key store, nothing sensitive is written to disk (memory mode).
 *   A value that cannot be decrypted is dropped and the caller re-seeds.
 * - Reads are synchronous from memory after `openSecureStorage`; writes are encrypted in the background.
 *
 * Limits: the device key protects data at rest against copies of the storage files and against other sites.
 * It does not protect against code running inside this origin, and it is lost with the browser profile.
 */
export interface KeyProvider {
  load(): Promise<CryptoKey | null>;
  save(key: CryptoKey): Promise<void>;
  remove(): Promise<void>;
}
export type StorageMode = "encrypted" | "memory";
export interface SecureStorage extends Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  readonly mode: StorageMode;
  /** Resolves when every queued write has reached the backing store. */
  flush(): Promise<void>;
  /** Replaces the device key and re-encrypts everything. */
  rotateKey(): Promise<void>;
  /** Deletes all encrypted data and the device key. */
  wipe(): Promise<void>;
  /** Names of values that could not be decrypted and were dropped, and legacy plaintext values that were encrypted. */
  readonly report: { dropped: string[]; migrated: string[] };
}

const PREFIX = "b360enc1:";
const SENSITIVE = /^b360-(rc1|draft)-/;
const enc = new TextEncoder();
const dec = new TextDecoder();

const toB64 = (u: Uint8Array): string => { let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = (b: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));

async function seal(key: CryptoKey, name: string, text: string): Promise<string> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(name) }, key, enc.encode(text)));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv); out.set(ct, iv.length);
  return PREFIX + toB64(out);
}
async function unseal(key: CryptoKey, name: string, value: string): Promise<string> {
  const raw = fromB64(value.slice(PREFIX.length));
  const pt = await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.subarray(0, 12), additionalData: enc.encode(name) }, key, raw.subarray(12));
  return dec.decode(pt);
}
const newKey = () => globalThis.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

/** Device key kept in IndexedDB. Returns null when IndexedDB is not available. */
export function idbKeyProvider(dbName = "b360-keys"): KeyProvider | null {
  if (typeof indexedDB === "undefined") return null;
  const open = () => new Promise<IDBDatabase>((res, rej) => {
    const r = indexedDB.open(dbName, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("keys");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const run = async <T,>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    try {
      return await new Promise<T>((res, rej) => { const rq = f(db.transaction("keys", mode).objectStore("keys")); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); });
    } finally { db.close(); }
  };
  return {
    load: async () => ((await run("readonly", (s) => s.get("device-v1"))) as CryptoKey | undefined) ?? null,
    save: async (k) => { await run("readwrite", (s) => s.put(k, "device-v1")); },
    remove: async () => { await run("readwrite", (s) => s.delete("device-v1")); },
  };
}

/** In-memory key store for tests. */
export function memoryKeyProvider(): KeyProvider {
  let k: CryptoKey | null = null;
  return { load: async () => k, save: async (x) => { k = x; }, remove: async () => { k = null; } };
}

export async function openSecureStorage(backing: Storage, keys: KeyProvider | null = idbKeyProvider()): Promise<SecureStorage> {
  const mem = new Map<string, string>();
  const report = { dropped: [] as string[], migrated: [] as string[] };
  let key: CryptoKey | null = null;
  try {
    if (keys && globalThis.crypto?.subtle) {
      key = await keys.load();
      if (!key) { key = await newKey(); await keys.save(key); }
    }
  } catch { key = null; }
  const names = (): string[] => { const out: string[] = []; for (let i = 0; i < backing.length; i++) { const n = backing.key(i); if (n && SENSITIVE.test(n)) out.push(n); } return out; };
  let chain: Promise<void> = Promise.resolve();
  const queue = (job: () => Promise<void>) => { chain = chain.then(job).catch(() => undefined); };
  const write = (name: string) => queue(async () => {
    const v = mem.get(name);
    if (!key) return;
    try { if (v === undefined) backing.removeItem(name); else backing.setItem(name, await seal(key, name, v)); } catch { /* quota or blocked: the value stays in memory */ }
  });

  if (key) {
    for (const n of names()) {
      const raw = backing.getItem(n);
      if (raw === null) continue;
      try {
        if (raw.startsWith(PREFIX)) mem.set(n, await unseal(key, n, raw));
        else { mem.set(n, raw); report.migrated.push(n); write(n); } // legacy plaintext from RC1: encrypt now
      } catch { report.dropped.push(n); backing.removeItem(n); }
    }
  }
  const api: SecureStorage = {
    get mode() { return key ? "encrypted" : "memory"; },
    report,
    getItem: (n) => mem.get(n) ?? null,
    setItem: (n, v) => { mem.set(n, String(v)); write(n); },
    removeItem: (n) => { mem.delete(n); write(n); },
    flush: () => chain,
    async rotateKey() {
      if (!key || !keys) throw new Error("no key to rotate");
      await chain;
      const next = await newKey();
      const sealed = new Map<string, string>();
      for (const [n, v] of mem) sealed.set(n, await seal(next, n, v));
      for (const [n, s] of sealed) backing.setItem(n, s);
      await keys.save(next);
      key = next;
    },
    async wipe() {
      await chain;
      for (const n of names()) backing.removeItem(n);
      mem.clear();
      await keys?.remove();
    },
  };
  await chain;
  return api;
}

let current: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null = null;
const fallback = new Map<string, string>();
const memoryOnly: Pick<Storage, "getItem" | "setItem" | "removeItem"> = {
  getItem: (k) => fallback.get(k) ?? null, setItem: (k, v) => { fallback.set(k, String(v)); }, removeItem: (k) => { fallback.delete(k); },
};
/** The storage that screens use for drafts. Set once at start-up; defaults to memory only. */
let handle: SecureStorage | null = null;
export const setSecureStorage = (s: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null) => { current = s; handle = s && "mode" in s ? (s as SecureStorage) : null; };
/** The full handle (mode, key rotation, wipe) when the app runs with encrypted storage. */
export const secureHandle = (): SecureStorage | null => handle;
export const secureStorage = (): Pick<Storage, "getItem" | "setItem" | "removeItem"> => current ?? memoryOnly;
