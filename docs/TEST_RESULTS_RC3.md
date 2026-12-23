# Test results (RC3)

Run on the build machine (Linux container) on the working tree that became the commit named in `COMMIT_SHA.txt` of the release. Numbers are from real runs.

| Suite | Result |
|---|---|
| `pnpm run check` (env example, ESLint, TypeScript strict, tests, build, production bundle gate) | exit 0 |
| Vitest, `packages/domain` | 156 passed |
| Vitest, `packages/mock-data` | 7 passed |
| Vitest, `apps/web` (jsdom, axe, keyboard, production mode with fake server) | 150 passed |
| Production bundle gate | demo build has the demo markers, production build has none, CSP names only the backend origin |
| Python tests (`tests/`) | 28 passed |
| SQL tests on real PostgreSQL 16 (`supabase/tests/run.sh`, auth shim) | ALL SQL TESTS PASSED (tenancy, book commit, admin, resident messages and statements) |
| Chromium end-to-end (`scripts/rc2-browser-e2e.cjs`, demo flavor, results in `RC3_BROWSER_RESULTS.json`) | 310 passed, 0 failed |
| Packaged Electron smoke test (Linux unpacked, demo flavor) | 13 of 13 checks passed |

## Not run
- Real Supabase/GoTrue (no Docker). Production sign-in and TOTP were only run against a fake server.
- Android APK on a device or emulator. Windows and macOS packages on their systems. iOS.
- Browser end-to-end of the production flavor.
- Load, performance, penetration tests.

## Defect found and fixed during RC3 testing
- `security.test.ts` checked that the 3-letter word `mgr` is absent from random base64 ciphertext. It failed in about 1 of 10 runs by chance. The check now covers words of 6 or more characters. No production code changed.
- Real bugs found by the SQL tests and fixed: anonymous users had execute rights on `b360` functions, and a denied-commit audit row was rolled back by the raised error.

CI (GitHub Actions) results are linked in `RELEASE_MANIFEST.json` (run URL) in the release artifacts.
