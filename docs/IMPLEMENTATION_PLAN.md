# Implementation plan (P0 output, updated for P1a)

**RC1 status (21 December 2026):** P1a to P4 delivered as an integrated demo release candidate. See `docs/RC1_RELEASE_NOTES.md`. Sections below are the original P0 plan and stay for history. Differences: platform wrappers live in `packaging/desktop` (Electron, decision 9 in `docs/DECISIONS.md`) and `packaging/mobile` (Capacitor), not in `apps/`. No Supabase project and no Workers API exist: they need owner authorization.

**Next steps that need the owner:** a private test backend (Supabase or similar) for real sign-in and row-level security; signing certificates; an Android build machine or `dl.google.com` access; a Mac for iOS; an independent security review.


Status: DEMO ONLY. Synthetic data. Nothing here is a production application.
Scope rule: this plan follows `AGENTS.md`. It changes no accepted requirement from `spec/` or `architecture/`.

## 1. Stack and pinned versions

Exact versions are pinned in `package.json` files and `pnpm-lock.yaml`. Source of each version: npm registry metadata (`dist-tags.latest`, `peerDependencies`, `engines`) on 2026-12-20, then confirmed by running the gates. Vendor documentation pages were not read (see `docs/P0_REPORT.md`, section "Limits of verification").

| Item | Version | Why this version |
|---|---|---|
| Node.js | 24 LTS (`.nvmrc`), CI also runs 22 | Node 24.24.0 is listed as LTS "Krypton" on nodejs.org. Engines range `^22.22.2 \|\| ^24.15.0` comes from jsdom and Vitest requirements. |
| pnpm | 12.30.1 | Workspace + lockfile. Pinned with `packageManager`. |
| React / React DOM | 19.3.1 | Latest stable. |
| Vite / @vitejs/plugin-react | 8.4.4 / 6.3.1 | plugin-react 6 requires Vite 8. |
| Vitest | 5.1.2 | Peers with Vite 8. Needs Node `^22.12 \|\| ^24 \|\| >=26`. |
| Testing Library | react 16.3.3, dom 10.4.2, jest-dom 8.0.0, user-event 14.6.15 | Keyboard and role-based tests. |
| jsdom | 31.3.0 | Needs Node `^22.22.2 \|\| ^24.15.0`. |
| TypeScript | **6.0.3** (latest is 7.1.2, not used) | typescript-eslint 8.76.0 supports `<6.1.0` only. |
| ESLint | **9.39.5** (latest is 10.17.0, not used) | eslint-plugin-jsx-a11y 6.10.2 supports ESLint `<=9`. npm marks 9.39.5 deprecated. Revisit when jsx-a11y supports 10. |
| typescript-eslint / react-hooks / jsx-a11y | 8.76.0 / 7.1.1 / 6.10.2 | Lint, hooks rules, accessibility rules. |
| vite-plugin-pwa (+ workbox-build, workbox-window) | 2.0.0 (+ 7.4.1) | App-shell precache only. |

Deferred, chosen later with the slice that needs them (not installed): react-router 8.5.5 (needs Node >=22.22), zod 4.6.7 (boundary validation), @playwright/test 1.66.1 + @axe-core/playwright 4.14.1 (browser, touch, accessibility tests), a Greek-capable PDF library (decision in slice 5).

## 2. Monorepo structure

```
apps/web               React 19 + TS responsive PWA (exists, shell only)
packages/mock-data     Synthetic 8-house fixture + golden values (exists)
packages/domain        PURE TS finance, rotation, rules (P1a slice 1). No React, no I/O.
packages/i18n          Extracted from apps/web when a second consumer exists
packages/ui            Extracted from apps/web when a second consumer exists
packages/api-client    P1a later slices, typed client for the API contract
workers/api            Cloudflare Workers API (P2 for webhooks/outbox; not before approval)
supabase/migrations    Only after owner authorizes a private test project
apps/mobile, apps/desktop   P4 (Capacitor, Tauri). Platform adapters only, no business logic.
reference, tests       Python executable spec (kept as the oracle for the TS port)
```

Rules: one shared TS core; wrappers hold no business logic; packages are created when first used, not before.

## 3. Gates (exist now)

`pnpm run check` runs: `.env.example` safety check, lint, typecheck, test, build. CI (`.github/workflows/ci.yml`) runs the same plus the Python reference tests, on Node 22 and 24, with `pnpm install --frozen-lockfile` and `pnpm audit --audit-level=high`.

Lint rule added: `Math.round/floor/ceil` are errors in app code (money must use integer allocation). Accessibility lint (jsx-a11y) is on.

## 4. Order of work after approval (P1a, one slice at a time, stop after each)

Each slice: normal, boundary, error, unauthorized and retry tests, keyboard and touch checks where UI exists, exact output reported, feature IDs updated with evidence.

1. `packages/domain`: port `allocate`, `manager_fee`, `mixed`, `payment_allocate` (M04, M12, M10). Python-generated golden file is the parity test. Internal BigInt for `cents * weight`. Includes 1 cent over 8 units, 1000 random conservation cases, and the decisions in `docs/P0_REPORT.md` section 5.
2. Setup: create building, add 8 units and owners from valid CSV, validate before finish (M01, M02, M22). Target: under 10 minutes.
3. Dated rules and snapshots, explicit manager, role change at month boundary (M03, M05, M06, M12).
4. Expenses, period preview, publish (idempotent, locked), reversal-only corrections, balanced ledger (M07, M08, M09).
5. Manual partial payment, one proof per payment, Greek PDF notice and receipt (M10, M11). Font and PDF approach decided here.
6. Resident view: own notices only, deny by default, no other unit's debt (M18, M24).

Persistence in P1a: a `Repository` interface with an in-memory/IndexedDB implementation. A Supabase adapter starts only after you authorize a private test project (question 6 in the report).

## 5. Ease-of-use targets (from RELEASE_GATES.md, not yet measured)

Create 8-unit building in under 10 minutes with valid CSV. Exact bill in 3 minutes or less after entry. Phone bottom navigation (Home, Bills, Community, More), tablet master-detail, desktop sidebar, line cards instead of wide tables, targets at least 44 px. The P0 shell implements the phone bottom nav and desktop sidebar only. None of the targets has been measured with users.
