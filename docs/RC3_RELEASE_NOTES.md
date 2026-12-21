# Building360 Intelligence V4.0 RC3 (4.0.0-rc.3)

Release candidate. Not reviewed independently. Do not publish or merge before review (PR #1 stays open).

## New in RC3
1. **Optional recovery key** for encrypted backups. User-held, 256 bit, separate from the passphrase. Rotation by re-protecting a backup. No escrow, no master key, the app never stores it. Old v1 backups still open.
2. **Supabase backend** (`supabase/`): tenancy, memberships, append-only book versions and audit, RLS, role and aal2 checks, optimistic sync, resident messages and statements. Tested on real PostgreSQL 16.
3. **Production flavor** (`VITE_APP_MODE=production`): server sign-in and TOTP, memory-only tokens, 15 s sync poll, fails closed. No demo accounts, codes or persona switching in the bundle (checked by a build gate).
4. **Release workflow** builds web (demo and production), Android, Windows, a source review ZIP, and a manifest with SHA-256 sums tied to the commit.
5. Apple export compliance left pending.

## Not in RC3
See `KNOWN_ISSUES_RC3.md`. In short: 82 features not implemented, resident client not wired to the server, backend never run on real Supabase, packages unsigned, nothing run on a device or on Windows/macOS/iOS.

## Documents
`FEATURE_COVERAGE_RC3.md`, `SECURITY_AUDIT_RC3.md`, `TEST_RESULTS_RC3.md`, `KNOWN_ISSUES_RC3.md`, `DEPLOYMENT_SUPABASE.md`, `INSTALL_RC3_BUILD.md`.
