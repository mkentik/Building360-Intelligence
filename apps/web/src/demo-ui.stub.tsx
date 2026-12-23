/* eslint-disable @typescript-eslint/no-unused-vars -- the stub keeps the exact signatures of demo-ui.tsx */
/** Production replacement of `demo-ui.tsx`. It has the same exports and contains no demo code, data or passwords. */
import type { Messages } from "./i18n";
import type { AppStore } from "./appStore";
import type { DemoStore } from "./store";

export const DEMO_BUILD = false as boolean;
export const isDemo = (_s: AppStore): _s is DemoStore => false;
export const defaultStore = (): AppStore => { throw new Error("A production build needs a production store"); };
export const startMode = (): { demo: true } => { throw new Error("demo is not part of this build"); };
export function WorkspacePicker(_p: { store: AppStore; t: Messages; onChange?: () => void }) { return null; }
export function DemoAccounts(_p: { store: AppStore; t: Messages; onPick: (userId: string, password: string, code: string) => void }) { return null; }
export const resetDemo = (_s: AppStore): void => { /* nothing to reset */ };
export const workspaceKey = (_s: AppStore): string => "prod";
