# Building360 Intelligence V4.0 RC1: release notes

Date: 21 December 2026. Branch `claude/practical-turing-omofov`, draft pull request 1 (not merged).

**Status: DEMO ONLY. Release candidate for review, not for production.** All data is synthetic. There is no server, no real sign-in, no real payment, no AI service and no external connection. Nothing was published to any store or hosting service.

## What RC1 contains

- One shared TypeScript core (`packages/domain`) with all business rules. The React shell (`apps/web`) and the platform wrappers (`packaging/`) hold no business logic.
- A responsive web app and PWA: phone, tablet and desktop layouts, light, dark and system themes, Greek and English, Simple and Professional modes, keyboard use, offline drafts.
- Three demo workspaces with synthetic data:
  - **8-house complex** (the agreed case from the specification): rotation of the manager role, manager fee and exemption, reserves.
  - **Apartment building**: a different configuration and plan tier, so plan gating is visible.
  - **Management company**: three buildings in one portfolio.
- Screens: Home, Bills, Community, Reserves, Assemblies, Manager rotation, Maintenance, Quotes, Reports, Energy, Documents, Insights, Portfolio, and More (settings, configuration, security, backups, data export).

## Coverage of the 432 planned features

| Status | Count |
|---|---:|
| Implemented and tested | 201 |
| Implemented but not fully tested | 138 |
| Integration-ready | 0 |
| Simulated | 5 |
| Blocked | 6 |
| Not implemented | 82 |

Per-feature evidence: `docs/FEATURE_COVERAGE_RC1.md` and the Status and Evidence columns of `spec/FEATURE_REGISTER.csv`. All 54 modules and all 432 features stay in the register. None was removed.

**Full production quality for all 432 features is not achieved.** 82 features are not implemented, 138 lack full tests, 5 are simulated and 6 are blocked.

## Packages

| Platform | File | State |
|---|---|---|
| Web / PWA | `apps/web/dist` (build output) | Built and tested in Chromium (266 browser checks). Not deployed. |
| Linux | `Building360-RC1-demo-linux-x86_64.AppImage`, `...-linux-x64.tar.gz` | Built. The unpacked binary passed 7 smoke checks under a virtual display. |
| Windows | `Building360-RC1-demo-win-x64.zip` | Built on Linux. Unsigned. **Not run on Windows.** |
| macOS | `Building360-RC1-demo-mac-x64.zip` | Built on Linux. Unsigned and not notarized. **Not run on macOS.** |
| Android | `packaging/mobile/android` (Capacitor project) | Project generated. **APK not built**: the Android SDK and Gradle plugins come from `dl.google.com`, which this environment blocks. |
| iOS / iPadOS | `packaging/mobile/ios` (Capacitor project) | Project generated. **Not built**: needs macOS, Xcode and an Apple developer account. |

The binary files are not in git. Their SHA-256 checksums are in `RC1_MANIFEST.txt` of the release folder.

## Changes since P1a

- New domain modules: configuration, funds and projects, rotation and handover, community, governance (assemblies, voting, signatures), documents, maintenance, procurement (award separation of duties), intelligence (rule-based, Simulated labels), treasury (arrangements, sandbox payment intents, reconciliation), platform, subscription tiers, security (local auth with PBKDF2 and TOTP, sessions, signed backups, CSV-injection guard, data export, erasure plan).
- Two kernel bugs found by the browser tests and fixed (see `docs/SECURITY_AUDIT_RC1.md`, section 4).
- Desktop wrapper (Electron) with a locked-down window. Mobile wrappers (Capacitor).

## Read next

- Install: `docs/INSTALL.md`
- User guides: `docs/USER_GUIDE_EN.md`, `docs/USER_GUIDE_EL.md`
- Test results: `docs/TEST_RESULTS_RC1.md`
- Security audit: `docs/SECURITY_AUDIT_RC1.md`
- Known issues: `docs/KNOWN_ISSUES_RC1.md`
- Screenshots: `docs/screenshots/rc1/`
