# Building360 Intelligence V4.0 RC2: release notes

Date: 21 December 2026. Branch `claude/practical-turing-omofov`, draft pull request 1 (not merged).

**Status: DEMO ONLY. Release candidate for review, not for production.** All data is synthetic. There is no server, no real payment, no AI service and no external connection. Nothing was published to any store or hosting service. No paid service was activated.

## What changed since RC1

**Security**
- Sign-in with password and two-step code, sessions, lockout, idle timeout, sign-out and password change.
- `Book.asSystem()` is gone. The system runner is private to the core package.
- Access guard: no live session means no access. Plan entitlements are enforced inside the book.
- Device storage is encrypted (AES-256-GCM, non-extractable key, rotation and wipe).
- Encrypted backups with a passphrase, and a restore that checks every part before it replaces data.

**Product**
- Receipts say "Not a fiscal document" in Greek and English.
- Skip to content link. Language attribute follows the UI language.
- Security screen: storage status, key rotation, password change, backup, restore, disaster recovery text, data export, erasure plan.
- Code splitting removes the 500 kB warning.

**Packaging**
- Android: debug APK built (5.0 MB). Not run on a device.
- iOS / iPadOS: project prepared for future signing (privacy manifest, build script, export options example). Not built.
- Desktop: Electron kept. RC2 packages for Linux, Windows and macOS.
- Security headers file for web hosting.

## What is real and what is not

| Area | State |
|---|---|
| Accounting core, allocation, statements, reversals, audit | Working and tested |
| Sign-in, sessions, MFA, lockout, idle timeout | Working and tested, **on the device only** (no server) |
| Encrypted storage and encrypted backup and restore | Working and tested |
| Entitlements and module visibility | Working and tested |
| Payments | **Simulated** (sandbox). Nothing moves money |
| Bank feed, Home Assistant, MQTT, OCR, AI rule extraction | **Simulated or blocked.** No external service |
| Vendor discovery | **Blocked** (needs external search and cost approval) |
| Android APK | Built, statically checked, **not run** |
| Windows and macOS packages | Built, **not run**, unsigned |
| Linux package | Built and smoke-tested (13 checks) |
| iOS / iPadOS | Prepared, **not built** |

## Coverage of the 432 planned features

| Status | RC1 | RC2 |
|---|---:|---:|
| Implemented and tested | 201 | 203 |
| Implemented but not fully tested | 138 | 137 |
| Integration-ready | 0 | 0 |
| Simulated | 5 | 5 |
| Blocked | 6 | 5 |
| Not implemented | 82 | 82 |

All 54 modules and all 432 features stay in the register. None was removed. **Full production quality for all 432 features is not achieved.**

## Tests

279 unit and component tests, 28 Python reference tests, 310 real-browser checks, 13 packaged desktop checks. Details: `docs/TEST_RESULTS_RC2.md`.

## Read next

`docs/INSTALL.md`, `docs/USER_GUIDE_EN.md`, `docs/USER_GUIDE_EL.md`, `docs/SECURITY_AUDIT_RC2.md`, `docs/KNOWN_ISSUES_RC2.md`, `docs/FEATURE_COVERAGE_RC2.md`, `docs/screenshots/rc2/`.
