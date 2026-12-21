# Test results: Building360 Intelligence V4.0 RC1

Recorded 21 December 2026 in the cloud container (Linux x64). These are the actual outputs. No test was skipped, disabled or weakened to pass.

## 1. Gates: `pnpm run check` (Node 24.24.0, pnpm 12.30.1)

Exit code 0. Steps: `.env.example` check, ESLint, TypeScript, tests, build.

| Package | Test files | Tests | Result |
|---|---:|---:|---|
| `packages/mock-data` | 1 | 7 | passed |
| `packages/domain` | 13 | 133 | passed |
| `apps/web` (Vitest, jsdom, Testing Library, axe-core) | 7 | 93 | passed |
| **Total** | **21** | **233** | **passed** |

Build: Vite built the app and the PWA precache (7 entries, 505.55 KiB). One warning: the main JS chunk is over 500 kB (known issue K20).

`pnpm audit --audit-level=high`: exit 0. Four moderate build-time advisories remain (security audit, R7).

CI on pull request 1 runs the same gates on Node 22 and Node 24, plus the Python reference tests. The last pushed commit before this report (1c10d65) passed all three CI jobs.

## 2. Python reference tests

`python3 -m unittest discover -s tests`: 28 tests, OK.

## 3. Real-browser suite: `scripts/rc1-browser-e2e.cjs`

Chromium through Playwright 1.63, against the production build served by `vite preview`. Full output: `docs/RC1_BROWSER_RESULTS.json`.

**268 checks passed, 0 failed.** Run time 9.7 s.

| Group | Checks | What it proves |
|---|---:|---|
| No horizontal overflow | 78 | 13 tabs x 3 sizes (phone 390x844, tablet 1024x768, desktop 1440x900) x 2 themes |
| Touch targets at least 44 px high | 78 | Same matrix. Buttons, selects, inputs and text areas in the main area and the navigation. Checkboxes, file inputs and the header controls are not measured. |
| Tab switch under 1 s | 78 | Measured 36 to 59 ms |
| Theme applied | 6 | Light and dark, 3 sizes |
| No console errors | 6 | All screens, 3 sizes x 2 themes |
| First load time | 3 | 110, 126 and 116 ms (localhost) |
| Journeys | 19 | Manager exemption in preview; rotation signature; procurement award needs a second person; sandbox RF payment and confirmation; state kept after reload; posting after reload; service worker active; offline banner, send disabled, offline reload keeps the draft; apartment plan gating; company portfolio with 3 buildings; keyboard-only flow; Greek default on a Greek phone; Content Security Policy present and blocking a foreign script |

Screenshots: `docs/screenshots/rc1/` (55 PNG files).

## 4. Packaged desktop app: `packaging/desktop/smoke-test.cjs`

Linux build, run under `xvfb-run` with Playwright's Electron driver. Run twice: on `release/linux-unpacked/building360-demo` and on the binary extracted from the shipped AppImage. **9 of 9 passed both times:**

1. loads `app://b360/index.html`
2. Content Security Policy present
3. no Node in the renderer
4. context isolation and sandbox on, Node integration off
5. outbound network blocked
6. new windows denied
7. records a payment
8. local demo data persists after reload
9. no unexpected console errors (this check found the service-worker bug, which is now fixed)

## 5. Not tested

- Windows and macOS packages: built, not run.
- Android and iOS: projects generated, not built, not run.
- Real devices (phones, tablets), screen readers (NVDA, VoiceOver, TalkBack), Firefox and Safari.
- Load, concurrency and multi-user behaviour: there is no server.
- Usability with real users.
