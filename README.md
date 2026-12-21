# Building360 Intelligence V4.0
Universal Cross-Platform Edition — Profit First
Planning & reference package • 20 December 2026

**START HERE / Μάνο:** This is a private-GitHub-ready development specification and executable reference tests, NOT a completed app or a deployed service. No account, external repository, payment, AI service or paid infrastructure has been activated.

## Πώς ξεκινάς από iPad
1. Unzip locally. Create a NEW private GitHub repository (suggested name building360-intelligence).
2. Upload the contents of this folder, not the ZIP itself. Preserve subdirectories including tests. Do not upload secrets or real residents' data.
3. Connect the repo to Claude Code Cloud. Open `prompts/00_START_CLAUDE.md` and paste it into Claude Code. Ask it to follow `AGENTS.md`.
4. Run phase P0, then P1 only. Do not build 400 functions in parallel. Work in small PRs, inspect results on an iPad and phone, run tests and merge only after approval.
5. The included Python reference is executable without dependencies: `python3 -m unittest discover -s tests -v`. It is not the final TypeScript engine. The SQL is a draft reference, not a deployed or fully security-tested migration.
6. Read `research/MARKET_SUMMARY.md`, `spec/PRODUCT.md`, `spec/FINANCE.md`, `spec/GOVERNANCE.md`, `architecture/ARCHITECTURE.md` before implementation.

## Contents
- 432 planned feature entries across 54 modules, priority and IDs in CSV.
- Evidence-backed preliminary market landscape; separate unknowns and demo verification plan.
- Deterministic reference engine and regression tests with synthetic 8-house case.
- SQL data model sketch, API contracts, security, cost and release gates, UI spec and phased Claude prompts.
- Country launch assumed Greece first, then EU, with country-specific rule packs and professional legal/accounting validation.
- Order: web/PWA → Android → Windows → iOS/iPadOS → macOS → Linux. Core UI is responsive on all browser devices from the start.

## Implementation status (V4.0 RC3, 21 December 2026): release candidate, not independently reviewed

RC3 adds an optional user-held backup recovery key, a Supabase backend (tested on real PostgreSQL 16, never on a hosted Supabase) and a separate production flavor that fails closed. The demo flavor stays synthetic-data only. See `docs/RC3_RELEASE_NOTES.md`, `docs/KNOWN_ISSUES_RC3.md`, `docs/DEPLOYMENT_SUPABASE.md`.

The lines below describe the RC2 baseline; feature counts are unchanged in RC3 (`docs/FEATURE_COVERAGE_RC3.md`).

Release candidate for review. Synthetic data only. No server, no real payments, no AI service, nothing published. Sign-in, sessions and authorization run on the device, not on a server.

- Coverage of the 432 features: 203 implemented and tested, 137 implemented but not fully tested, 5 simulated, 5 blocked, 82 not implemented. Full production quality for all 432 features is **not** achieved. Details: `docs/FEATURE_COVERAGE_RC2.md` and `spec/FEATURE_REGISTER.csv`.
- Tests (RC3: 313 unit and component tests, 28 Python, 310 browser checks, 13 desktop checks, SQL suite on PostgreSQL 16, see `docs/TEST_RESULTS_RC3.md`; RC2 had 279 unit and component tests), 28 Python reference tests, 310 real-browser checks, 13 packaged desktop checks. Details: `docs/TEST_RESULTS_RC2.md`.
- Packages: web/PWA and Linux built and tested; Android debug APK built (not run on a device); Windows and macOS built, not run; iOS project prepared, not built. Details: `docs/RC2_RELEASE_NOTES.md`, `docs/INSTALL.md`.
- Read also: `docs/USER_GUIDE_EL.md`, `docs/USER_GUIDE_EN.md`, `docs/SECURITY_AUDIT_RC2.md`, `docs/KNOWN_ISSUES_RC2.md`, `docs/DECISIONS.md`.

Run `pnpm install && pnpm run check` (Node 22.22.2+ or 24.15+, pnpm 12.30.1) and `python3 -m unittest discover -s tests -v` from the repository root.

Earlier status reports: `docs/RC1_RELEASE_NOTES.md`, `docs/P0_REPORT.md`, `docs/P1A_EVIDENCE.txt`.
