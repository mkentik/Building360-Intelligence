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

## Implementation status (P1a, 20 December 2026): DEMO ONLY
Local-only demo with synthetic data for the 8-house case: allocation engine (equal, ownership share, mixed), custom services with dated rules, manager fee with exemption, recurring and exceptional expenses, monthly statements, partial payments, receipts, append-only history with reversals, 10 roles, Greek and English, responsive layouts. No sign-in, no database, no payments, no external service. 38 of 432 register rows are `Implemented (P1a demo)`, 24 are `Partial`, the rest `Planned`; each cites its test in `spec/FEATURE_REGISTER.csv`. Read `docs/P0_REPORT.md` (section 8 and known gaps), `docs/DECISIONS.md`, `docs/P1A_EVIDENCE.txt`. Run `pnpm install && pnpm run check` (Node 22.22.2+ or 24.15+, pnpm 12.30.1) and `python3 -m unittest discover -s tests -v` from the repository root.
