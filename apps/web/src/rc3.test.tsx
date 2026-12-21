import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";
import { fastStore, openSessions, signInAs } from "./testkit";
import { setSecureStorage } from "./secureStorage";

afterEach(() => { cleanup(); setSecureStorage(null); });

/** Captures every Blob the UI offers for download, so a test can read the file the user would get. */
function captureDownloads() {
  const urlApi = URL as unknown as { createObjectURL?: (b: Blob) => string; revokeObjectURL?: (u: string) => void };
  const oldCreate = urlApi.createObjectURL, oldRevoke = urlApi.revokeObjectURL;
  const OrigBlob = globalThis.Blob;
  const blobs: Blob[] = [];
  urlApi.createObjectURL = () => "blob:test";
  urlApi.revokeObjectURL = () => undefined;
  globalThis.Blob = class extends OrigBlob { constructor(parts?: BlobPart[], o?: BlobPropertyBag) { super(parts, o); blobs.push(this); } } as typeof Blob;
  const text = (b: Blob) => new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsText(b); });
  return {
    blobs, text,
    restore() {
      globalThis.Blob = OrigBlob;
      if (oldCreate) urlApi.createObjectURL = oldCreate; else delete urlApi.createObjectURL;
      if (oldRevoke) urlApi.revokeObjectURL = oldRevoke; else delete urlApi.revokeObjectURL;
    },
  };
}
const PASS = "correct horse battery";
const PASS2 = "second passphrase here";
async function openSecurity(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "More" }));
  await user.click(screen.getByRole("button", { name: "Security and data" }));
}

describe("RC3 backup recovery key in the UI", () => {
  it("creates a backup with an optional recovery key, shows the key once, and restores with the key only", async () => {
    const cap = captureDownloads();
    try {
      const store = fastStore();
      await openSessions(store);
      await signInAs(store, "mgr");
      const user = userEvent.setup();
      render(<App initialLocale="en" store={store} />);
      await openSecurity(user);
      // Without the option, no key is created.
      const pass1 = () => screen.getAllByLabelText("Backup passphrase (12 characters or more)")[0]!;
      await user.type(pass1(), PASS);
      await user.type(screen.getByLabelText("Repeat the passphrase"), PASS);
      await user.click(screen.getByRole("button", { name: "Create encrypted backup" }));
      await screen.findByText(/Backup file created/);
      expect(screen.queryByTestId("recovery-key")).toBeNull();
      // With the option, the key is shown once and the file has a second slot.
      await user.type(pass1(), PASS);
      await user.type(screen.getByLabelText("Repeat the passphrase"), PASS);
      await user.click(screen.getByLabelText(/Also protect this backup with a recovery key/));
      await user.click(screen.getByRole("button", { name: "Create encrypted backup" }));
      const box = await screen.findByTestId("recovery-key");
      const key = screen.getByTestId("recovery-key-text").textContent ?? "";
      expect(key).toMatch(/^B360R(-[A-Z2-7]{7}){8}$/);
      expect(box).toHaveTextContent("It is shown only once");
      const backupText = await cap.text(cap.blobs.filter((b) => b.size > 1000).at(-1)!);
      expect(backupText).toContain('"kind":"recovery"');
      expect(backupText).not.toContain(key.replace(/-/g, "")); // the key itself is not in the file
      // The user cannot hide the key before confirming storage.
      const hide = screen.getByRole("button", { name: "Hide the recovery key" });
      expect(hide).toBeDisabled();
      await user.click(screen.getByRole("button", { name: "Download recovery key file" }));
      const keyFile = await cap.text(cap.blobs.at(-1)!);
      expect(keyFile).toContain(key);
      expect(keyFile).toContain("Anyone who has this key and the backup file can read the backup");
      await user.click(screen.getByLabelText("I stored the recovery key separately from the backup"));
      await user.click(hide);
      expect(screen.queryByTestId("recovery-key")).toBeNull();
      expect(document.body.textContent).not.toContain(key); // the application no longer holds it
      // Change data, then restore with the recovery key only.
      store.book().recordPayment("treas", { unit: "U3", amountMinor: 500, date: "2027-02-09", method: "cash", reference: "after", key: "after-key-backup" });
      await user.upload(screen.getByLabelText("Backup file"), new File([backupText], "b.b360bak"));
      expect(await screen.findByText(/This file has a recovery key \(key id [0-9a-f]{12}\)/)).toBeInTheDocument();
      await user.click(screen.getAllByRole("button", { name: "Recovery key" })[0]!); // the restore selector
      const rp = screen.getByLabelText("Recovery key (starts with B360R)");
      await user.type(rp, key.slice(0, -3)); // incomplete
      await user.click(screen.getByRole("button", { name: "Verify and restore" }));
      await user.click(screen.getByRole("button", { name: "Confirm" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("incomplete or has a typing mistake");
      expect(store.book().payments("mgr", "U3")).toHaveLength(1); // nothing changed
      await user.clear(rp); await user.type(rp, key.toLowerCase().replace(/-/g, " "));
      await user.click(screen.getByRole("button", { name: "Verify and restore" }));
      await user.click(screen.getByRole("button", { name: "Confirm" }));
      await screen.findByRole("heading", { name: "Sign in" });
      await openSessions(store);
      expect(store.book().payments("mgr", "U3")).toHaveLength(0);
      expect(store.book().reconcile("mgr").ok).toBe(true);
    } finally { cap.restore(); }
  }, 60000);

  it("re-protects a backup file: new passphrase and new key, old secrets stop working on the new file", async () => {
    const cap = captureDownloads();
    try {
      const store = fastStore();
      await openSessions(store);
      await signInAs(store, "mgr");
      const user = userEvent.setup();
      render(<App initialLocale="en" store={store} />);
      await openSecurity(user);
      const pass1 = () => screen.getAllByLabelText("Backup passphrase (12 characters or more)")[0]!;
      await user.type(pass1(), PASS);
      await user.type(screen.getByLabelText("Repeat the passphrase"), PASS);
      await user.click(screen.getByLabelText(/Also protect this backup with a recovery key/));
      await user.click(screen.getByRole("button", { name: "Create encrypted backup" }));
      const oldKey = (await screen.findByTestId("recovery-key-text")).textContent ?? "";
      const oldFile = await cap.text(cap.blobs.filter((b) => b.size > 1000).at(-1)!);
      await user.click(screen.getByLabelText("I stored the recovery key separately from the backup"));
      await user.click(screen.getByRole("button", { name: "Hide the recovery key" }));
      // Re-protect with the OLD RECOVERY KEY as the current secret.
      await user.upload(screen.getByLabelText("Backup file to re-protect"), new File([oldFile], "old.b360bak"));
      await user.click(screen.getAllByRole("button", { name: "Recovery key" })[1]!); // the re-protect selector
      await user.type(screen.getByLabelText("Recovery key (starts with B360R)", { selector: "input" }), oldKey);
      await user.type(screen.getByLabelText("New passphrase (12 characters or more)"), PASS2);
      await user.click(screen.getByRole("button", { name: "Create re-protected file" }));
      const newKey = (await screen.findByTestId("recovery-key-text")).textContent ?? "";
      expect(newKey).not.toBe(oldKey);
      const newFile = await cap.text(cap.blobs.filter((b) => b.size > 1000).at(-1)!);
      expect(newFile).not.toBe(oldFile);
      expect(JSON.parse(newFile).ct).toBe(JSON.parse(oldFile).ct); // only the key slots changed
      // Verify against the domain: the new file opens with the new secrets, not with the old ones.
      const { openSealedBackup, parseSealedBackup } = await import("@b360/domain");
      const now = () => store.book().nowIso();
      await expect(openSealedBackup(parseSealedBackup(newFile), { recoveryKey: newKey }, now)).resolves.toBeTruthy();
      await expect(openSealedBackup(parseSealedBackup(newFile), PASS2, now)).resolves.toBeTruthy();
      await expect(openSealedBackup(parseSealedBackup(newFile), { recoveryKey: oldKey }, now)).rejects.toThrow(/wrong passphrase or damaged/);
      await expect(openSealedBackup(parseSealedBackup(newFile), PASS, now)).rejects.toThrow(/wrong passphrase or damaged/);
      expect(store.book().snapshot().audit.some((a) => a.action === "backup.reprotect")).toBe(true);
    } finally { cap.restore(); }
  }, 60000);

  it("works in Greek and has no accessibility violations on the new controls", async () => {
    const store = fastStore();
    await openSessions(store);
    await signInAs(store, "mgr");
    const user = userEvent.setup();
    const { container } = render(<App initialLocale="el" store={store} />);
    await user.click(screen.getByRole("button", { name: "Περισσότερα" }));
    await user.click(screen.getByRole("button", { name: /Ασφάλεια/ }));
    expect(screen.getByLabelText(/Προστασία του αντιγράφου και με κλειδί ανάκτησης/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Νέα προστασία αρχείου αντιγράφου/ })).toBeInTheDocument();
    const { default: axe } = await import("axe-core");
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });
});
