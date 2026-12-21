# Owner decisions

Recorded 20 December 2026, on conditional approval of P0.

1. Reserve rounding: final-installment true-up, for example `[33, 33, 34]`. Specifications and regression tests updated.
2. Manager exemption: no zero-value financial posting. Statements and audit history show EUR 0.00 and the exemption reason.
3. All missing user roles are implemented with strict permissions and tenant isolation.
4. The redundant ZIP is removed after all extracted files were verified.
5. Dependencies must be stable, compatible and security-checked.
6. P1a stays local-only with synthetic data. No paid services or external API costs.
7. Remaining conflicts in `docs/P0_REPORT.md` are resolved (section 8 of that report).
8. Pull request 1 and CI results are monitored. Failing builds are not merged.

Scope of P1a: allocation engine, customizable services, equal, ownership-share and mixed allocation, automatic manager compensation and exemptions, recurring and exceptional expenses, monthly statements, partial payments and balances, receipts, immutable financial history, Greek and English UI, responsive layouts, automated tests.

Cost assumption: P1a has zero external cost. Pricing and unit-economics assumptions in `business/` are unchanged and not used by the app.

## RC1 (21 December 2026)

Master order: the uploaded "Full Development Master Prompt" replaces the stop-after-each-phase rule. Work continued from P1a to an integrated RC1 without intermediate approvals, within these limits: no external cost, no paid service, no publishing.

Technical decisions taken during RC1 (no scope change):

9. Desktop wrapper: Electron with a locked-down window, kept outside the pnpm workspace (`packaging/desktop`). **This deviates from `architecture/ARCHITECTURE.md`, which names Tauri. Owner confirmation is needed: keep Electron or switch to Tauri.** Reason for the RC1 choice: Electron builds Linux, Windows and macOS packages from this Linux container. Tauri needs a Rust toolchain and per-platform system WebView libraries, and Windows and macOS Tauri builds need those platforms. Cost of the choice: larger packages (about 120 to 150 MB versus a few MB for Tauri) and a bundled Chromium to keep updated. The wrapper holds no business logic, so switching later touches only `packaging/desktop`.
10. Mobile wrappers: Capacitor 9 (`packaging/mobile`), as planned. No business logic in any wrapper.
11. Content Security Policy is added only to the built web app. The dev server needs an inline script.
12. The Apartment demo uses the Professional tier to show plan gating. Energy is hidden there on purpose.
13. Feature statuses use the six labels of the master prompt, section 20. A mock or placeholder is never counted as implemented. `scripts/feature-audit.py` writes the statuses and `docs/FEATURE_COVERAGE_RC1.md`.
14. Blocked by environment or owner decision: Android SDK download (`dl.google.com` not allowed), iOS build (needs a Mac), code signing, vendor discovery and OCR services (external cost).

Cost assumption for RC1: zero external cost. No account, plan, API key or paid service was created or used.
