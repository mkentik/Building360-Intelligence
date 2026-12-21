# Test results: Building360 Intelligence V4.0 RC2

Recorded 21 December 2026 in the cloud container (Linux x64). These are actual outputs. No test was skipped, disabled or weakened to pass. Tests that broke because sign-in now exists were rewritten to sign in first. Their assertions were not loosened.

## 1. Gates: `pnpm run check` (Node 24.24.0, pnpm 12.30.1)

Steps: `.env.example` check, ESLint, TypeScript (3 projects), tests, build.

| Package | Test files | Tests | Result |
|---|---:|---:|---|
| `packages/mock-data` | 1 | 7 | passed |
| `packages/domain` | 13 | 147 | passed |
| `apps/web` (Vitest, jsdom, Testing Library, axe-core) | 9 | 125 | passed |
| **Total** | **23** | **279** | **passed** |

RC1 had 233 tests. RC2 adds 46. New areas: sessions and sign-in (lockout, MFA, idle timeout, password change), the private system runner and the access guard, plan entitlements inside the book, encrypted backup and restore, encrypted device storage and key rotation, receipt notice (Greek and English), skip link, `html lang`, accessibility (axe, Greek and English).

Build: no chunk warning. Main chunks: `react-vendor` 217 kB, `index` 322 kB (known issue K20 from RC1 is closed).

`pnpm audit --audit-level=high`: exit 0. Four moderate build-time advisories remain (`docs/KNOWN_ISSUES_RC2.md`, N7).

## 2. Python reference tests

`python3 -m unittest discover -s tests`: 28 tests, OK.

## 3. Real-browser suite: `scripts/rc2-browser-e2e.cjs`

Chromium through Playwright 1.63, against the production build served by `vite preview`. Full output: `docs/RC2_BROWSER_RESULTS.json`.

**310 checks passed, 0 failed.** Run time 16.7 s.

| Group | Checks | What it proves |
|---|---:|---|
| No horizontal overflow | 79 | 13 tabs x 3 sizes (phone 390x844, tablet 1024x768, desktop 1440x900) x 2 themes, plus the sign-in screen |
| Touch targets at least 44 px high | 78 | Same matrix |
| Tab switch under 1 s | 78 | Same matrix |
| Theme applied, no console errors, first load | 15 | Light and dark, 3 sizes |
| Sign-in | 12 | Signed-out state, sign-in layout on phone, tablet and desktop in both themes |
| Skip link | 4 | First Tab stop, Enter moves focus to `#main`, signed out and signed in |
| Authentication | 5 | Wrong password refused, MFA required for privileged roles, wrong code refused, sessions per workspace |
| Storage | 5 | Stored data is ciphertext (`b360enc1:`), the key is not extractable, the session token is only in `sessionStorage`, no `asSystem` on `window` |
| Receipt | 3 | "Not a fiscal document" text in English and Greek, also in print media |
| Backup and restore | 5 | Download is ciphertext, wrong passphrase refused, restore replaces data and ends all sessions |
| Idle timeout | 1 | 30 minutes without activity ends the session (browser clock control) |
| Journeys | 20 | Manager exemption, rotation signature, award separation of duties, sandbox payment, state after reload, posting after reload, service worker, offline drafts, plan gating, portfolio, keyboard flow, Greek default, CSP |

Screenshots: `docs/screenshots/rc2/` (59 PNG files).

## 4. Packaged desktop app: `packaging/desktop/smoke-test.cjs`

Linux build (`release/linux-unpacked/building360-demo`), run under `xvfb-run` with Playwright's Electron driver. **13 of 13 passed.** New in RC2: sign-in as treasurer, encrypted storage, security headers (CSP with `frame-ancestors 'none'`, `nosniff`, no referrer, COOP).

## 5. Android APK (static checks only)

`packaging/mobile/android/app/build/outputs/apk/debug/app-debug.apk`, 5.0 MB, built with Gradle after the `dl.google.com` allowance.

- `aapt2`: package `demo.building360.intelligence`, versionCode 2, versionName 4.0.0-rc.2, label "Building360 RC2 Demo". No permission requested except the internal Android receiver permission. `allowBackup` is false.
- `apksigner`: signed with the Android debug certificate.
- The RC2 web bundle is inside the APK.

**The APK was not installed or run on a device or emulator.** Downloading a backup file from the Android WebView is untested.

## 6. Not tested

- Windows and macOS packages: built, not run.
- iOS / iPadOS: project prepared, not built (needs a Mac, Xcode and an Apple developer account).
- Android on a device or emulator.
- Real phones and tablets, screen readers (NVDA, VoiceOver, TalkBack), Firefox and Safari.
- Load, concurrency and multi-user behaviour: there is no server.
- Usability with real users (ease-of-use targets are not measured).
- Independent penetration test.
