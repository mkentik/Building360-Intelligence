import type { Messages } from "./i18n";
import type { AppStore } from "./appStore";
import { SetupWizard } from "./SetupWizard";

/** First-run screen for a production building that has no ledger yet. Only a role that may write sees it (the server checks again). */
export function SetupScreen({ store, t, name, draftKey = "first" }: { store: AppStore; t: Messages; name: string; draftKey?: string }) {
  const errorText = (e: unknown) => {
    const c = e && typeof e === "object" && "code" in e ? String((e as { code: unknown }).code) : "UNAVAILABLE";
    return (t[`err${c}` as "errUNAVAILABLE"] as string | undefined) ?? t.errFORBIDDEN;
  };
  return (
    <main id="main" className="main" tabIndex={-1}>
      <h1>{t.prodSetupTitle}: {name}</h1>
      <p>{t.prodSetupText}</p>
      <SetupWizard t={t} draftKey={draftKey} onCreate={(rows) => store.initBuilding(rows)} errorText={errorText} />
    </main>
  );
}
