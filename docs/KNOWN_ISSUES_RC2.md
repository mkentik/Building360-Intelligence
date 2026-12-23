# Known issues: Building360 Intelligence V4.0 RC2

Status of every RC1 issue, then what remains. "Closed" means fixed and verified by a test named in `docs/TEST_RESULTS_RC2.md`.

## 1. RC1 issues

| # | RC1 issue | RC2 status |
|---|---|---|
| K1 | Android APK not built | **Closed.** Debug APK built (5.0 MB). Not run on a device. Debug-signed. |
| K2 | iOS / iPadOS not built | **Open, prepared.** Project updated (version, privacy manifest, `build-ios.sh`, `ExportOptions.plist.example`). Needs a Mac, Xcode and an Apple developer account. |
| K3 | Windows zip not run | **Open.** Rebuilt as RC2. Not run on Windows. |
| K4 | macOS zip not run, not signed | **Open.** Rebuilt as RC2 (x64). Not run, not signed, not notarized. |
| K5 | No package signed | **Open.** Needs certificates (cost, owner decision). |
| K6 | Nothing published | **Unchanged, by design.** |
| K7 | Not all 432 features at production quality | **Open.** RC2: 203 implemented and tested, 137 implemented but not fully tested, 5 simulated, 5 blocked, 82 not implemented. See `docs/FEATURE_COVERAGE_RC2.md`. |
| K8 | No real sign-in | **Closed for the demo.** Sign-in screen, password, two-step code, sessions, lockout, idle timeout, sign-out, password change. It runs on the device (see R1 below). |
| K9 | Receipts without "not a fiscal document" text | **Closed.** Each receipt shows the notice in Greek and English. |
| K10 | No "Skip to content" link | **Closed.** First Tab stop, moves focus to the main area. Checked in a real browser. |
| K11 | Apartment demo hides Energy | **Open, by design.** Plan gating demo. Entitlements are now enforced inside the book too, so the same rule holds for any caller. |
| K12 | Payment, bank feed, Home Assistant, MQTT, OCR, AI simulated or blocked | **Open.** No external service is connected. |
| K13 | Vendor discovery blocked | **Open.** Needs an external search service and cost approval. |
| K14 | Local data unencrypted, per device | **Closed for encryption** (AES-256-GCM, non-extractable key). **Open for sync**: there is no sync between devices. |
| K15 | Ease-of-use targets not measured | **Open.** Needs real users. |
| K17 | Build-tool advisories | **Open, low.** See section 2. |
| K18 | ESLint 9 and TypeScript 6 pins | **Unchanged.** |
| K19 | Smoke test uses `--no-sandbox` | **Unchanged.** Test container only. |
| K20 | Single JS file over 500 kB | **Closed.** Code splitting: `react-vendor` 217 kB, `index` 322 kB. |
| K21 | Electron versus Tauri | **Closed by owner decision.** Electron is kept for the current desktop release. |

## 2. Open items in RC2

| # | Issue | Why it matters | What unblocks it |
|---|---|---|---|
| N1 | Sign-in and authorization run in the same browser process as the app. A person who controls the device or the browser profile can attack them. | This is a demo control, not a security boundary against a hostile device owner. | A real server with server-side checks and database row-level security. Owner decision and cost. |
| N2 | The demo sign-in shortcut fills the demo password and the current two-step code. | Demo convenience. Must be removed in any real build. | Remove `demoCode` and the shortcut buttons for production. |
| N3 | Backup passphrase recovery: a lost passphrase means the backup cannot be opened. | By design. There is no recovery key. | Owner decision on key escrow. |
| N4 | The Android WebView download of the encrypted backup is untested. | Blob downloads behave differently in WebViews. | Test on a device. A native share plugin may be needed. |
| N5 | APK is debug-signed. Windows, macOS and Linux packages are unsigned. | Install warnings. No update channel. | Signing keys and certificates (cost, owner decision). |
| N6 | `ITSAppUsesNonExemptEncryption` is not set in the iOS `Info.plist`. | The app uses AES-256-GCM. Export-compliance answers are a legal and owner decision. | Owner decision before the first App Store Connect upload. |
| N7 | Moderate build-time advisories (`glob`, `minimatch`, `semver`) through `vite-plugin-pwa` > `workbox-build` and `electron-builder`. | Build time only. Not in the shipped bundle. `pnpm audit --audit-level=high` passes. | Upgrade when compatible versions exist. |
| N8 | HTTP security headers are in `apps/web/public/_headers`. No host exists. | Headers only work when a host honours that file. | Choose a host (owner decision). |
| N9 | No independent review, no fuzzing, no licence review. | Required before production. | Budget and owner decision. |
| N10 | Idle timeout and session lifetime are checked in the app. A closed tab does not end a session until the timeout. | Normal for client sessions. | Server sessions. |
