# Known issues (RC3)

## Blocked or needing the owner
- No hosted Supabase project exists. Production mode has never talked to a real Supabase/GoTrue. Needs the owner to create a project (free tier) and set two repository variables.
- Apple export compliance is pending verification. No iOS build.
- Windows and macOS packages are unsigned. No code-signing certificate was bought.
- Real payments, e-invoicing, bank feeds, OCR, search service and AI are not connected. Payments are sandbox only. AI is simulated.

## Not implemented or incomplete
- 82 of 432 features are Not implemented (see `FEATURE_COVERAGE_RC3.md`). 137 are Implemented but not fully tested, 5 Simulated, 5 Blocked, 203 Implemented and tested. RC3 added backend security and recovery, not new feature coverage, so the counts match RC2.
- Resident messaging and statements exist on the server (tables, functions, SQL tests). The client does not use them. Residents cannot sign in to production.
- Synchronization is polling of a version number every 15 seconds. A conflict reloads the server version. There is no merge.
- Server authority is coarse (see `DEPLOYMENT_SUPABASE.md`).
- Portfolio, plan and usage are not stored on the server.
- Owner and contractor selectors in production show short ids.

## Untested
- APK on a device, Windows and macOS packages on their systems, iOS.
- Real GoTrue sign-in and TOTP enrolment.
- Any load or performance test.
- No independent security review.
