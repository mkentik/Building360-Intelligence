/** Test helpers. Fast key derivation, no persistence of the session token, and sign-in shortcuts for the synthetic demo accounts. */
import { createDemoStore, DEMO_PASSWORD, type DemoStore, type StoreOptions } from "./store";
import { personasFor } from "./workspaces";

type Store_ = Parameters<typeof createDemoStore>[0];

export const fastStore = (storage: Store_ = null, opts: StoreOptions = {}): DemoStore =>
  createDemoStore(storage, undefined, { kdfIterations: 1000, sessions: null, ...opts });

const codeFor = (store: DemoStore, userId: string) => store.demoCode(userId) ?? undefined;

/** Signs the tab in as one demo user (UI session). */
export async function signInAs(store: DemoStore, userId: string): Promise<void> {
  await store.ready();
  store.signOut();
  await store.signIn(userId, DEMO_PASSWORD, codeFor(store, userId));
}

/** Gives every demo user of the current workspace a live session, so tests can call the book directly as that user. */
export async function openSessions(store: DemoStore): Promise<void> {
  await store.ready();
  for (const p of personasFor(store.workspace())) await store.gateway().signIn(p.id, DEMO_PASSWORD, codeFor(store, p.id));
}
