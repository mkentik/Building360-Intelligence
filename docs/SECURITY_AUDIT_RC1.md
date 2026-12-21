# Security audit: Building360 Intelligence V4.0 RC1

Date: 21 December 2026. Scope: `packages/domain`, `apps/web`, `packaging/desktop`, `packaging/mobile`. Method: code review by the implementer, automated tests, real-browser checks and a packaged-app smoke test. **This is a self-review, not an independent penetration test.** An external review is required before any production use.

## 1. Summary

RC1 is a local demo. It has no server, no real accounts and no network services. The largest risks for production are therefore missing parts (real authentication, server-side authorization and database row-level security), not defects in shipped code. Section 5 lists them.

## 2. Controls that exist and are tested

| Area | Control | Evidence |
|---|---|---|
| Authorization | Deny by default. Every read and write calls `can()` with a permission and a unit or building scope. | `permissions.ts`, `kernel.test.ts`, module tests (unauthorized cases) |
| Resident privacy | An owner or tenant sees only their own unit. No screen shows another resident's debt. | `App.test.tsx`, `rc1.test.tsx`, browser journeys |
| Tenant isolation | Each book belongs to one organisation and building. Backups refuse a different building. | `security.test.ts` (`BACKUP_TENANT`) |
| Financial integrity | Integer cents, deterministic allocation, append-only journals, reversals instead of edits, frozen records, idempotency keys. | `allocation.test.ts`, `book.test.ts`, `kernel.test.ts` |
| Separation of duties | Fund transfers need a second approver. Procurement award cannot be approved by its preparer. Rotation needs appointment and handover. | `funds.test.ts`, `procurement.test.ts`, `rotation.test.ts` |
| Audit | Each state change writes an audit record. Audit records are frozen. | `kernel.test.ts` |
| Passwords (core only) | PBKDF2-HMAC-SHA256 with a random salt, constant-time compare, lockout after failed attempts. | `crypto.test.ts`, `security.test.ts` |
| Two-step codes (core only) | TOTP (RFC 6238) with a time window. | `crypto.test.ts` (RFC test vectors), `security.test.ts` |
| Sessions (core only) | Expiry, revoke one, revoke all. | `security.test.ts` |
| Backups | Canonical JSON, SHA-256 and HMAC. Restore fails closed on format, checksum, signature or tenant mismatch. | `security.test.ts` |
| Exports | Spreadsheet formula neutralisation (CSV injection). | `security.test.ts` |
| Untrusted input | Imported CSV is staged and validated before use. Search and document text are treated as data. | `security.test.ts`, `platform.test.ts` |
| AI | No AI service. Suggestions are rule-based or labelled "Simulated". AI never posts, pays, authorizes or decides. | `platform.test.ts`, UI labels |
| Payments | Sandbox only. No card or bank data is collected. The sandbox note says the confirmation is not a fiscal receipt. Receipts show the global DEMO banner but carry no disclaimer of their own (known issue K9). | `treasury.test.ts` |
| Web app | Content Security Policy in the built app: same origin only, `object-src 'none'`, no inline scripts. A browser check proves a foreign script is blocked. | `apps/web/vite.config.ts`, `RC1_BROWSER_RESULTS.json` (`csp-*`) |
| Desktop app | No Node in the renderer, context isolation, sandbox, private `app://` scheme with a path-traversal check, new windows denied, navigation away blocked, all permission requests denied, all http(s)/ws requests blocked, spell-check dictionary download disabled. | `packaging/desktop/main.cjs`, `smoke-test.cjs` (9 checks pass) |
| Mobile shells | `androidScheme: https`, web debugging off, no plugins beyond Capacitor core. | `packaging/mobile/capacitor.config.json` (not built, not tested) |

## 3. Data

- Only synthetic data. No real names, phone numbers, IBANs or debts are in the repository or the seed.
- The demo stores its state in `localStorage` without encryption. Anyone with access to the device and browser profile can read it. This is acceptable for a demo and **not acceptable for production**.
- The demo backup key is the constant `demo-backup-key-not-secret` in `SettingsScreens.tsx`. It proves the mechanism only. Production needs a per-tenant key held outside the client.

## 4. Defects found and fixed during RC1

1. **Listeners ran inside transactions.** `Book.changed()` notified listeners before a transaction committed. A save could store a state that was later rolled back, and the final status of a payment request was not saved. Fix: notifications wait for the outermost commit and never fire after a rollback. Test: `kernel.test.ts` "listeners see only committed state", `seed.test.ts`.
2. **A restored book could not post.** Restore and rollback froze whole arrays, so new postings failed after a reload. Fix: `freezeRecords` freezes each record but not the arrays. Tests: `kernel.test.ts`, `seed.test.ts`, browser check `posting-after-reload`.
3. **Missing permission checks** on maintenance contracts and parts, procurement RFQ lists and treasury arrangements. Fixed and tested in the module tests.
4. **Desktop service worker failed** to register on the `app://` scheme (console error). Fixed with `allowServiceWorkers` on the private scheme. Found by the new console-error smoke check.

## 5. Open risks and gaps (must be closed before production)

| # | Risk | Severity for production | Note |
|---|---|---|---|
| R1 | No real authentication. The persona switch is a demo control. | Critical | The core has password, TOTP and session code, but no sign-in screen and no server. |
| R2 | Authorization runs in the client only. | Critical | Production needs server-side checks and database row-level security. The draft SQL in `architecture/` is not deployed or tested. |
| R3 | `Book.asSystem()` is public. | High | Any code holding a `Book` can bypass permissions. It is used for seeding and system jobs. Production must restrict it to server code. |
| R4 | Unencrypted local storage. | High | See section 3. |
| R5 | Demo backup key is a constant. | High | See section 3. |
| R6 | Packages are unsigned. | Medium | Windows, macOS and Android builds need signing certificates (owner decision and cost). |
| R7 | Build-tool dependencies have 4 moderate advisories (`glob`, `minimatch` through `vite-plugin-pwa` > `workbox-build`). The desktop build tool (`electron-builder`) has moderate advisories in `glob`, `minimatch`, `semver`. | Low | Build-time only, not shipped in the app bundle. `pnpm audit --audit-level=high` passes. Upgrade when fixed versions are compatible. |
| R8 | The `--no-sandbox` flag is used only by the smoke test, because the container runs as root. | Info | The shipped app does not pass this flag. |
| R9 | No HTTP security headers (HSTS, frame-ancestors). | Medium | The demo has no host. Set them at the hosting layer. |
| R10 | No independent review, no fuzzing, no dependency licence review. | Medium | Plan these before production. |

## 6. Network behaviour

The web app and desktop app make no external requests. The desktop smoke test checks that an outbound `fetch` is blocked. The browser suite records zero console errors on all screens at three sizes and two themes. The Android and iOS shells were not run.
