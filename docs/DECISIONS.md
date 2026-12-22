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

9. Desktop wrapper: Electron with a locked-down window, kept outside the pnpm workspace (`packaging/desktop`). **This deviates from `architecture/ARCHITECTURE.md`, which names Tauri. Resolved in RC2 (decision 15): Electron is kept.** Reason for the RC1 choice: Electron builds Linux, Windows and macOS packages from this Linux container. Tauri needs a Rust toolchain and per-platform system WebView libraries, and Windows and macOS Tauri builds need those platforms. Cost of the choice: larger packages (about 120 to 150 MB versus a few MB for Tauri) and a bundled Chromium to keep updated. The wrapper holds no business logic, so switching later touches only `packaging/desktop`.
10. Mobile wrappers: Capacitor 9 (`packaging/mobile`), as planned. No business logic in any wrapper.
11. Content Security Policy is added only to the built web app. The dev server needs an inline script.
12. The Apartment demo uses the Professional tier to show plan gating. Energy is hidden there on purpose.
13. Feature statuses use the six labels of the master prompt, section 20. A mock or placeholder is never counted as implemented. `scripts/feature-audit.py` writes the statuses and `docs/FEATURE_COVERAGE_RC1.md`.
14. Blocked by environment or owner decision: Android SDK download (`dl.google.com` not allowed), iOS build (needs a Mac), code signing, vendor discovery and OCR services (external cost).

Cost assumption for RC1: zero external cost. No account, plan, API key or paid service was created or used.

## RC2 (21 December 2026)

Owner decisions received with the RC2 order:

15. Electron stays for the current desktop release (resolves decision 9). Tauri can be reconsidered later. Only `packaging/desktop` would change.
16. Android: `dl.google.com` was allowed in the personal environment `building360-intelligence`. The debug APK was built.
17. iOS / iPadOS: projects are prepared for future signing and distribution. No Apple account was used.
18. All 54 modules and 432 planned features stay in the register. No regressions: the RC1 tests were kept and rewritten only to sign in first.

Technical decisions taken during RC2 (no scope change):

19. Authorization stays in the shared TypeScript core. `Book.asSystem()` is removed. The system runner is private to the package. A real server remains an external requirement.
20. Sessions: PBKDF2-SHA256, 30 minutes idle timeout, 12 hours maximum, lockout after 5 failures for 15 minutes, two-step code for privileged roles.
21. Device storage: AES-256-GCM with a non-extractable CryptoKey in IndexedDB. Theme and mode preferences stay in plain storage (not sensitive).
22. Backups: passphrase-derived key (PBKDF2), AES-256-GCM, inner HMAC. No key escrow (owner decision pending, N3 in `docs/KNOWN_ISSUES_RC2.md`).
23. The iOS key `ITSAppUsesNonExemptEncryption` is left unset. The export-compliance answer is a legal and owner decision.
24. Plan entitlements are enforced inside `Book.can()` through `ACTION_FEATURE`. Core bookkeeping is never gated.

Cost assumption for RC2: zero external cost. No account, plan, API key or paid service was created or used. Allowing one host (`dl.google.com`) in the personal environment was an owner-approved network change, not a paid service.

## RC3 decisions
- Recovery keys are optional and held only by the user. No central escrow and no universal master key. Losing both passphrase and key means the backup is lost. (Owner decision, RC3 order.)
- Backend is Supabase (free tier, local first). No paid service activated. No project created.
- Demo and production are separate builds. Production fails closed.
- Server authority is coarse in RC3: access, history and tenant checks on the server, financial rules in the client core. Assumption, to be revisited.
- Production plan tier is `enterprise` with billing off. Assumption, no pricing decided.
- Apple encryption export compliance stays pending until verified.
- Electron stays as the desktop shell.
- Connect extends M19 and M20 in one screen. In builds with a server the old chat tab of Community is hidden.
- Push uses Web Push with own VAPID keys (free). No push company. Android APK push uses Firebase Cloud Messaging (free) and stays off until the owner creates a Firebase project; native iOS push stays blocked until a paid Apple account exists.
- Sign-out turns push off by default. Retention is off by default, because deletion cannot be undone. A payment declaration never posts money by itself.
- Connect limits (2,000 messages, 5,000 pushes per day, 100 MB per company) are assumptions for the free tier.
