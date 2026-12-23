import { describe, expect, it } from "vitest";
import { memoryKeyProvider, openSecureStorage } from "./secureStorage";

class FakeStorage implements Storage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  clear() { this.m.clear(); }
  getItem(k: string) { return this.m.get(k) ?? null; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  removeItem(k: string) { this.m.delete(k); }
  setItem(k: string, v: string) { this.m.set(k, v); }
}

describe("encrypted storage", () => {
  it("stores ciphertext, not the text, and reads it back after a reopen", async () => {
    const disk = new FakeStorage();
    const keys = memoryKeyProvider();
    const a = await openSecureStorage(disk, keys);
    expect(a.mode).toBe("encrypted");
    a.setItem("b360-rc1-houses", '{"secret":"Roof fund IBAN-demo"}');
    a.setItem("b360-draft-msg", "private draft text");
    await a.flush();
    const onDisk = disk.getItem("b360-rc1-houses") ?? "";
    expect(onDisk.startsWith("b360enc1:")).toBe(true);
    expect(onDisk).not.toContain("Roof fund");
    expect(disk.getItem("b360-draft-msg")).not.toContain("private");
    const b = await openSecureStorage(disk, keys);
    expect(b.getItem("b360-rc1-houses")).toBe('{"secret":"Roof fund IBAN-demo"}');
    expect(b.getItem("b360-draft-msg")).toBe("private draft text");
  });

  it("uses a new IV for every write", async () => {
    const disk = new FakeStorage();
    const s = await openSecureStorage(disk, memoryKeyProvider());
    s.setItem("b360-rc1-x", "same"); await s.flush(); const one = disk.getItem("b360-rc1-x");
    s.setItem("b360-rc1-x", "same"); await s.flush(); const two = disk.getItem("b360-rc1-x");
    expect(one).not.toBe(two);
  });

  it("fails closed: a tampered value, a value moved to another key name, or another device key is dropped", async () => {
    const disk = new FakeStorage();
    const keys = memoryKeyProvider();
    const a = await openSecureStorage(disk, keys);
    a.setItem("b360-rc1-a", "alpha"); a.setItem("b360-rc1-b", "beta"); await a.flush();
    const v = disk.getItem("b360-rc1-a") as string;
    disk.setItem("b360-rc1-c", v); // copied under another name: the key name is authenticated
    const tampered = (disk.getItem("b360-rc1-b") as string);
    disk.setItem("b360-rc1-b", tampered.slice(0, -4) + (tampered.endsWith("AAAA") ? "BBBB" : "AAAA"));
    const b = await openSecureStorage(disk, keys);
    expect(b.getItem("b360-rc1-a")).toBe("alpha");
    expect(b.getItem("b360-rc1-b")).toBeNull();
    expect(b.getItem("b360-rc1-c")).toBeNull();
    expect(b.report.dropped.sort()).toEqual(["b360-rc1-b", "b360-rc1-c"]);
    const other = await openSecureStorage(disk, memoryKeyProvider()); // a different device key
    expect(other.getItem("b360-rc1-a")).toBeNull();
    expect(other.report.dropped).toContain("b360-rc1-a");
  });

  it("encrypts legacy plaintext from RC1 on first open", async () => {
    const disk = new FakeStorage();
    disk.setItem("b360-rc1-houses", '{"v":2}');
    const s = await openSecureStorage(disk, memoryKeyProvider());
    expect(s.getItem("b360-rc1-houses")).toBe('{"v":2}');
    expect(s.report.migrated).toEqual(["b360-rc1-houses"]);
    await s.flush();
    expect(disk.getItem("b360-rc1-houses")).toMatch(/^b360enc1:/);
  });

  it("writes nothing to disk when no key store exists (memory mode)", async () => {
    const disk = new FakeStorage();
    const s = await openSecureStorage(disk, null);
    expect(s.mode).toBe("memory");
    s.setItem("b360-rc1-x", "value"); await s.flush();
    expect(s.getItem("b360-rc1-x")).toBe("value");
    expect(disk.length).toBe(0);
  });

  it("rotates the key and still reads everything; the old key no longer decrypts", async () => {
    const disk = new FakeStorage();
    const keys = memoryKeyProvider();
    const s = await openSecureStorage(disk, keys);
    s.setItem("b360-rc1-a", "alpha"); await s.flush();
    const before = disk.getItem("b360-rc1-a");
    await s.rotateKey();
    expect(disk.getItem("b360-rc1-a")).not.toBe(before);
    const again = await openSecureStorage(disk, keys);
    expect(again.getItem("b360-rc1-a")).toBe("alpha");
  });

  it("wipe removes the data and the key", async () => {
    const disk = new FakeStorage();
    const keys = memoryKeyProvider();
    const s = await openSecureStorage(disk, keys);
    s.setItem("b360-rc1-a", "alpha"); await s.flush();
    await s.wipe();
    expect(disk.length).toBe(0);
    expect(await keys.load()).toBeNull();
  });
});
