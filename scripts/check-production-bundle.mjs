// Gate: a production build must not contain demo credentials, demo personas, seeded fixtures or the demo module.
// It builds the web app twice into temporary folders: demo (must contain the markers, so the check is not empty) and production (must not).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MARKERS = ["Demo-Passw0rd-2027", "demo-ui", "own5", "atreas", "coadmin", "(demo)", "createDemoBook", "b360-rc1-"];
const build = (env) => {
  const out = mkdtempSync(join(tmpdir(), "b360-bundle-"));
  execFileSync("pnpm", ["--filter", "@b360/web", "exec", "vite", "build", "--outDir", out, "--emptyOutDir"], { stdio: "pipe", env: { ...process.env, ...env } });
  return out;
};
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const hits = (dir) => {
  const text = walk(dir).filter((f) => /\.(js|css|html|json|webmanifest|map)$/.test(f)).map((f) => readFileSync(f, "utf8")).join("\n");
  return MARKERS.filter((m) => text.includes(m));
};
const errors = [];
let start = 0;
const demo = build({ VITE_APP_MODE: "demo" });
const prod = build({ VITE_APP_MODE: "production", VITE_SUPABASE_URL: "https://example.invalid", VITE_SUPABASE_ANON_KEY: "sb_publishable_placeholder" });
try {
  const inDemo = hits(demo);
  for (const m of ["Demo-Passw0rd-2027", "own5", "coadmin", "b360-rc1-"]) if (!inDemo.includes(m)) errors.push(`demo build lacks "${m}": the check would prove nothing`);
  const inProd = hits(prod);
  for (const m of inProd) errors.push(`production build contains demo marker "${m}"`);
  const html = readFileSync(join(prod, "index.html"), "utf8");
  if (!/connect-src 'self' https:\/\/example\.invalid/.test(html)) errors.push("production CSP does not name exactly the backend origin");
  // What a phone must load before the sign-in screen. Screens and the ledger are separate files, loaded when they are needed.
  const first = [...html.matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+\.js)"/g)].map((m) => m[1]);
  start = first.reduce((n, f) => n + statSync(join(prod, f)).size, 0);
  if (first.length === 0 || start > 500_000) errors.push(`start code is ${start} bytes in ${first.length} files; the limit is 500000`);
  if (/DEMO/.test(html) || /DEMO/.test(readFileSync(join(prod, "manifest.webmanifest"), "utf8"))) errors.push("production title or manifest still says DEMO");
} finally { rmSync(demo, { recursive: true, force: true }); rmSync(prod, { recursive: true, force: true }); }
if (errors.length) { console.error("check-production-bundle FAILED:\n- " + errors.join("\n- ")); process.exit(1); }
console.log("check-production-bundle OK: demo build has the markers, production build has none, CSP names only the backend, start code " + start + " bytes.");
