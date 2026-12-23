# Security audit (RC3, self-assessment, not independent)

## Controls added in RC3
| Area | Control | Evidence |
|---|---|---|
| Recovery | Optional user-held 256-bit recovery key per backup (slot wrapping a random master key). Rotation by rewrap. No escrow, no master key, the app never stores the key. | `security.test.ts`, `rc3.test.tsx` |
| Tenant isolation | RLS enabled and forced, no table grants, definer functions with fixed search_path, PUBLIC and anon execute revoked | `supabase/tests/*.sql` on real PostgreSQL 16 |
| Authorization | Role and effective-date checks on the server. aal2 required. Last-admin protection. `platform_ops` cannot be granted. | `20_book_commit.sql` |
| Integrity | Append-only versions, audit, messages, statements. Balanced journals. Tenant id match. 8 MiB cap. Optimistic version check. | `20_book_commit.sql`, `30_resident.sql` |
| Resident privacy | A resident reads only the building announcements, their own unit thread and statements of their own unit. Never another unit's debt. | `30_resident.sql` |
| Connect | Private channels closed to management, auditors and other companies. Own live topic only. Private files. Push text generic by default and encrypted for the device. Known push services only. Worker secret and VAPID key only in the database. | `91_connect.sql`, `connect.live.test.ts`, `connect-push.test.ts` |
| Files | Content inspection on device and server, quarantine until checked, block list by hash, hidden photo data removed. Not a signature antivirus. | `92_files.sql`, `inspect.test.ts`, `edge.test.ts`, `residents.live.test.ts` |
| Declarations and invitations | Own unit only; management of the building decides; no automatic posting. Codes stored hashed, single use, bound to an email, second step needed first. Roles limited by the inviter's role. | `93_residents.sql`, `residents.live.test.ts` |
| Sign-out | Removes the push address on server and device by default. | `push.test.tsx`, `connect-browser-e2e.cjs --push` |
| Demo/production split | Separate build flag. Production bundle contains none of the demo markers. CSP lists exactly one backend origin. Service-role keys refused. | `check-production-bundle.mjs`, `mode.test.ts` |
| Fail closed | Backend down gives an unavailable screen with no data. Residents are blocked. | `production.test.tsx` |
| Tokens | Memory only. 30 min idle, 12 h maximum. | `production.test.tsx` |

## Findings and residual risks
1. **Low (was Medium).** The server now recomputes allocations (migration 7) and checks approvals, payers, bank account changes and ledger balances (migration 9). Rules outside those areas still run in the client only.
2. **Medium.** Not tested against real GoTrue. The aal2 claim is read from the JWT by `b360.is_aal2()`. The shim mimics it. Real behaviour must be checked.
3. **Low.** Published statements are stored as sent by management.
4. **Low.** Unsigned desktop packages. Debug-signed APK.
5. **Info.** Backups use AES-256-GCM, PBKDF2 for passphrases, HKDF for recovery keys. A lost passphrase and lost recovery key means the backup cannot be opened. This is intended.
6. **Info.** No dependency audit service ran beyond the CI audit step. No penetration test.
