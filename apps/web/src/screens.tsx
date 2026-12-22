import { Suspense, use, useEffect, type ComponentType, type ReactNode } from "react";

/**
 * Every screen is its own file, loaded when it is first opened. The service worker keeps all files on the device after the first visit,
 * so an installed app opens every screen without a connection too.
 */
const loaders: (() => Promise<unknown>)[] = [];
const screen = <P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> => {
  let ready: ComponentType<P> | null = null;
  let job: Promise<ComponentType<P>> | null = null;
  // A failure stays for one second, so the error screen appears. After that "try again" loads the file again.
  const start = () => (job ??= load().then((c) => (ready = c), (e: unknown) => { setTimeout(() => { job = null; }, 1000); throw e instanceof Error ? e : new Error("load"); }));
  loaders.push(start);
  return function Screen(p: P) { const C = ready ?? use(start()); return <C {...p} />; };
};
/** Loads all screens. The app calls it when it has nothing else to do after the sign-in; tests call it first. */
export const loadAll = (): Promise<unknown> => Promise.all(loaders.map((l) => l().catch(() => undefined)));

/** Shows a line of text while a screen loads. */
export function Wait({ text, children }: { text: string; children: ReactNode }) {
  useEffect(() => {
    const t = setTimeout(() => { void loadAll(); }, 3000);
    return () => clearTimeout(t);
  }, []);
  return <Suspense fallback={<p role="status">{text}</p>}>{children}</Suspense>;
}

export const SetupGuide = screen(() => import("./SetupGuide").then((m) => m.SetupGuide));
export const SetupScreen = screen(() => import("./SetupScreen").then((m) => m.SetupScreen));
export const Bills = screen(() => import("./BillsScreens").then((m) => m.Bills));
export const More = screen(() => import("./MoreScreens").then((m) => m.More));
export const FundsScreen = screen(() => import("./FundsScreen").then((m) => m.FundsScreen));
export const TreasuryScreen = screen(() => import("./TreasuryScreen").then((m) => m.TreasuryScreen));
export const RotationScreen = screen(() => import("./RotationScreen").then((m) => m.RotationScreen));
export const CommunityScreen = screen(() => import("./CommunityScreen").then((m) => m.CommunityScreen));
export const GovernanceScreen = screen(() => import("./GovernanceScreen").then((m) => m.GovernanceScreen));
export const MaintenanceScreen = screen(() => import("./MaintenanceScreen").then((m) => m.MaintenanceScreen));
export const ProcurementScreen = screen(() => import("./ProcurementScreen").then((m) => m.ProcurementScreen));
export const ReportsScreen = screen(() => import("./ReportsScreen").then((m) => m.ReportsScreen));
export const EnergyScreen = screen(() => import("./EnergyScreen").then((m) => m.EnergyScreen));
export const DocumentsScreen = screen(() => import("./DocumentsScreen").then((m) => m.DocumentsScreen));
export const InsightsScreen = screen(() => import("./InsightsScreen").then((m) => m.InsightsScreen));
export const AdminScreen = screen(() => import("./AdminScreen").then((m) => m.AdminScreen));
export const PlatformScreen = screen(() => import("./PlatformScreen").then((m) => m.PlatformScreen));
export const AdminOnlyApp = screen(() => import("./ProdAdminScreen").then((m) => m.AdminOnlyApp));
export const ProdCompanyScreen = screen(() => import("./ProdAdminScreen").then((m) => m.ProdCompanyScreen));
export const ProdPlatformScreen = screen(() => import("./ProdAdminScreen").then((m) => m.ProdPlatformScreen));
export const PortfolioScreen = screen(() => import("./PortfolioScreen").then((m) => m.PortfolioScreen));
export const StructureScreen = screen(() => import("./StructureScreen").then((m) => m.StructureScreen));
export const Connect = screen(() => import("./ConnectScreen").then((m) => m.Connect));
export const MessagesScreen = screen(() => import("./MessagesScreen").then((m) => m.MessagesScreen));
export const ResidentApp = screen(() => import("./MessagesScreen").then((m) => m.ResidentApp));
export const ResidentsScreen = screen(() => import("./ResidentsScreen").then((m) => m.ResidentsScreen));
