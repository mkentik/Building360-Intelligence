// Gate: .env.example must be safe, and no real env file may be tracked by git.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const path = process.argv[2] ?? ".env.example";
const errors = [];
const lines = readFileSync(path, "utf8").split(/\r?\n/);

const REQUIRED = {
  APP_MODE: "demo",
  PAYMENTS_ENABLED: "false",
  AI_ENABLED: "false",
  OUTBOUND_EMAIL_ENABLED: "false",
  MONTHLY_EXTERNAL_COST_CAP_MINOR: "0",
  VITE_APP_MODE: "demo",
};
const SECRET_NAME = /(KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|SERVICE_ROLE|DSN)/i;
const SECRET_VALUE = /(sk_(live|test)_|eyJ[A-Za-z0-9_-]{10,}|-----BEGIN|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|xox[bap]-)/;

// The Supabase anon key is public by design (row level security protects the data), so its name is allowed with VITE_. Its value must stay empty here.
const PUBLIC_BY_DESIGN = new Set(["VITE_SUPABASE_ANON_KEY"]);
const seen = {};
for (const [i, raw] of lines.entries()) {
  const line = raw.trim();
  if (!line || line.startsWith("#")) continue;
  const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
  if (!m) { errors.push(`line ${i + 1}: not KEY=VALUE`); continue; }
  const [, name, value] = m;
  seen[name] = value;
  if (name.startsWith("VITE_") && SECRET_NAME.test(name) && !PUBLIC_BY_DESIGN.has(name)) errors.push(`${name}: secret-like name with VITE_ prefix (public in bundle)`);
  if (PUBLIC_BY_DESIGN.has(name) && value !== "") errors.push(`${name}: must be empty in .env.example`);
  if (SECRET_NAME.test(name) && value !== "" && !PUBLIC_BY_DESIGN.has(name)) errors.push(`${name}: secret-like variable must be empty in .env.example`);
  if (SECRET_VALUE.test(value)) errors.push(`${name}: value looks like a real credential`);
}
for (const [name, want] of Object.entries(REQUIRED)) {
  if (seen[name] !== want) errors.push(`${name} must be ${want} (found ${seen[name] ?? "missing"})`);
}

if (path === ".env.example") {
  const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n")
    .filter((f) => /(^|\/)\.env($|\.)/.test(f) && !f.endsWith(".env.example"));
  for (const f of tracked) errors.push(`tracked env file: ${f}`);
}

if (errors.length) {
  console.error("check-env-example FAILED:\n - " + errors.join("\n - "));
  process.exit(1);
}
console.log(`check-env-example OK (${Object.keys(seen).length} variables, no secrets, no tracked env files)`);
