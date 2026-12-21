# Known issues: Building360 Intelligence V4.0 RC1

## Not built or not run

| # | Issue | Why | What unblocks it |
|---|---|---|---|
| K1 | Android APK not built. | The Android SDK and Gradle plugins download from `dl.google.com`. This environment's network blocks that host (HTTP 403). | Allow `dl.google.com` in the environment, or build on a machine with Android Studio (`docs/INSTALL.md`, section 6). |
| K2 | iOS / iPadOS app not built. | Needs macOS with Xcode and an Apple developer account. | A Mac and an Apple account (cost and owner decision). |
| K3 | Windows zip built but not run on Windows. | No Windows machine here. | Test on Windows 10/11. |
| K4 | macOS zip built but not run on macOS. Not signed, not notarized. Intel (x64) only. | No Mac here. Signing needs an Apple account. | Test on a Mac. Add an arm64 build there. |
| K5 | No package is signed. | Signing certificates cost money and need owner approval. | Owner decision. |
| K6 | Nothing is published or deployed. | Publishing needs owner authorization (master prompt, sections 14 and 18). | Owner decision. |

## Functional gaps

| # | Issue |
|---|---|
| K7 | 82 of 432 features are not implemented, 138 are implemented but not fully tested, 5 are simulated, 6 are blocked. See `docs/FEATURE_COVERAGE_RC1.md`. Full production quality for all 432 features is not achieved. |
| K8 | No real sign-in. The persona switch is a demo control. Password, two-step code and session logic exist in the core only. |
| K9 | Receipts carry no "not a fiscal document" text of their own. Only the global DEMO banner and the sandbox payment note say this. |
| K10 | No "Skip to content" link. Keyboard users must Tab through the header controls first. |
| K11 | The Apartment building demo is on the Professional tier, which has no Energy entitlement. Energy is therefore hidden there on purpose, to show plan gating. Use the 8-house complex or the company demo to see Energy. |
| K12 | Payment provider, bank feed, Home Assistant, MQTT, OCR and AI rule extraction are simulated or blocked. No external service is connected. |
| K13 | Vendor discovery (M42-01, M42-03) is blocked: it needs an external search service and cost approval. The app never invents suppliers or quotes. |
| K14 | Data lives only in this browser's local storage, unencrypted, per device. There is no sync between devices. |
| K15 | Ease-of-use targets (8-unit setup under 10 minutes, bill in 3 minutes) are not measured with real users. |

## Technical notes

| # | Note |
|---|---|
| K17 | Build-tool dependency advisories (moderate, build time only). See `docs/SECURITY_AUDIT_RC1.md`, R7. |
| K18 | ESLint stays on 9.39.5 and TypeScript on 6.0.3 for plugin compatibility (see `docs/IMPLEMENTATION_PLAN.md`). |
| K19 | The desktop smoke test runs the app with `--no-sandbox` because the test container runs as root. The shipped app does not use this flag. |
| K20 | The web build is one JavaScript file over 500 kB (Vite warns). First load in the browser suite takes 110 to 130 ms on localhost; on a slow mobile network it will be slower. Code splitting is not done yet. |
| K21 | The desktop wrapper uses Electron, but `architecture/ARCHITECTURE.md` names Tauri. Owner confirmation needed (`docs/DECISIONS.md`, decision 9). |
