# Final Beta status

Honest status. Full production quality for all 432 features is NOT achieved. See `FEATURE_COVERAGE_RC3.md` for the per-feature status (203 Implemented and tested, 137 Implemented but not fully tested, 5 Simulated, 5 Blocked, 82 Not implemented).

## Node 22 CI failure at commit 00c1d0e (item 7): root cause found
- Job "Web gates (Node 22)" failed in `packages/domain/src/security.test.ts`, test "seals with a passphrase...".
- Message: `expected '{"format":"b360-backup-enc-v2",...' not to contain 'mgr'`.
- Cause: the test asserted that the 3-letter text "mgr" does not appear in random base64 ciphertext. A random string contains any 3-letter text by chance in roughly 1 of 10 runs. The failure depends on the random key and nonce, not on Node 22 and not on the product.
- Fix (commit a47731e): the test checks only words of 6 or more characters. Probability of a chance match is now negligible. No product code changed.

## Staging project (item 1)
- Supabase Free Tier, name `building360-staging`, region eu-central-1, ref `ncekzufwoplgoozqpfob`. Cost: 0. No paid add-on.
- Four migrations applied (`b360_tenancy`, `b360_book_rpc`, `b360_admin_rpc`, `b360_resident`). Security advisors: only INFO "rls_enabled_no_policy" on `book_versions`, `messages`, `statements`. This is intended: those tables are reachable only through security-definer functions.
- Eight synthetic users were inserted by SQL (no real data). Their passwords and TOTP secrets are not in the repository.
- Anonymous sign-up on the staging project could not be checked or changed with the available tools. A new account without membership receives no data.

## Live multi-user test (item 4)
`apps/web/src/staging.live.test.ts` runs against the real GoTrue and PostgREST. 11 of 11 passed on the last run. It covers password and TOTP sign-in for 8 users, wrong credentials, role isolation, an 8-house book with a partial payment, optimistic concurrency, append-only history, messages, statements, revocation and last-admin protection.
- The live test found a real bug: PostgREST returns HTTP 503 for our version conflict (SQLSTATE 40001), which the client treated as "server unavailable". Fixed in `supabaseBackend.ts` (`mapError`), with a regression test.
- Limits: the test drives the client backend and RPCs from Node. Separate physical devices and browsers were not used. Financial calculations run in the shared TypeScript core (unit tests), not on the server.

## Application identifiers (item 2)
`com.mkentik.building360` (production), `.staging`, `.demo`. PROPOSED only. Store availability was NOT verified (no store accounts). `node packaging/set-flavor.cjs demo|staging|production` switches them.

## Not feasible or blocked
- Item 11, private browser staging: not possible without cost or extra accounts. The repository is public, so Pages and artifacts are public. Alternative: run `vite preview` locally with the staging build.
- Apple export compliance, code signing, store listing: not done. iOS is a build-ready project; the CI compiles it for the simulator without signing.
- Paid integrations (payments, e-invoicing, bank feeds, OCR, AI billing) stay disabled. Payments are sandbox only. AI is simulated.
- Artifacts cannot be downloaded from the build container (blob host blocked). Checksums come from the manifest job log.

## Known gaps
- Server authority is coarse. Allocation and approval rules run in the client core. The server checks roles, versions, balanced journals, tenant ids and append-only history.
- No independent security review. No load test. APK, Windows, macOS and iOS packages were not run on real devices.

## Property structure management (added after the first Final Beta report)

See docs/STRUCTURE_FEATURE.md. Domain, wizard screen (EL/EN), CSV/Excel import, approvals and a server guard (migration 5, applied to staging). Tests: 33 new domain tests, 5 UI tests, 21 SQL tests, 1 live staging test. Known limits are listed in that file.
