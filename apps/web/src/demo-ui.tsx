/**
 * Everything that exists only in the demo build: seeded workspaces, persona shortcuts, the shared demo password,
 * the workspace picker and the reset button. Production builds replace this file with `demo-ui.stub.tsx` (see vite.config.ts),
 * so none of this code or data is shipped in a production bundle.
 */
import { fmt, type Messages } from "./i18n";
import type { AppStore } from "./appStore";
import { secureStorage } from "./secureStorage";
import { DEMO_PASSWORD, createDemoStore, type DemoStore } from "./store";
import { WORKSPACES, personasFor, type WorkspaceId } from "./workspaces";

export const DEMO_BUILD = true as boolean;
export const isDemo = (s: AppStore): s is DemoStore => s.kind === "demo";
export const defaultStore = (): AppStore => createDemoStore(secureStorage());
export const startMode = (): { demo: true } => ({ demo: true });

export function WorkspacePicker({ store, t, onChange }: { store: AppStore; t: Messages; onChange?: () => void }) {
  if (!isDemo(store)) return null;
  return (
    <label><span className="label">{t.workspace}</span>{" "}
      <select value={store.workspace()} onChange={(e) => { store.setWorkspace(e.target.value as WorkspaceId); onChange?.(); }}>
        {WORKSPACES.map((w) => <option key={w} value={w}>{t[`ws_${w}` as "ws_houses"]}</option>)}
      </select></label>
  );
}

export function DemoAccounts({ store, t, onPick }: { store: AppStore; t: Messages; onPick: (userId: string, password: string, code: string) => void }) {
  if (!isDemo(store)) return null;
  const pick = async (uid: string) => { await store.ready(); onPick(uid, DEMO_PASSWORD, store.demoCode(uid) ?? ""); }; // the demo accounts are created on first use
  return (
    <section aria-label={t.demoAccounts}>
      <h2>{t.demoAccounts}</h2>
      <p className="note">{t.demoAccountsNote}</p>
      <ul className="demo-accounts">
        {personasFor(store.workspace()).map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => void pick(p.id)} aria-label={`${t.demoUse}: ${p.id} (${t[`role_${p.role}` as "role_manager"]}${p.unit ? ` ${p.unit}` : ""})`}>
              <code>{p.id}</code> {t[`role_${p.role}` as "role_manager"]}{p.unit ? ` ${p.unit}` : ""}
            </button>
          </li>
        ))}
      </ul>
      <p className="note">{fmt(t.demoPasswordLabel + ": {pw}", { pw: DEMO_PASSWORD })}</p>
    </section>
  );
}

export const resetDemo = (s: AppStore): void => { if (isDemo(s)) s.reset(); };
export const workspaceKey = (s: AppStore): string => (isDemo(s) ? s.workspace() : "prod");
