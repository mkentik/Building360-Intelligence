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

## Packaging notes
- The production Android APK keeps the application id `demo.building360.intelligence`. A real application id needs an owner decision (it cannot change after a store release). It was not changed.
- Production artifacts carry the suffix `-unconfigured` until the repository variables `B360_SUPABASE_URL` and `B360_SUPABASE_ANON_KEY` are set. Such a build shows the "not configured" screen and fails closed.
- Android APKs are debug builds, signed with a debug key. The workflow checks with `aapt2` that the demo APK has no INTERNET permission and the production APK has it. The APKs were not run.
- GitHub artifact downloads were not possible from the build container (the artifact storage host is blocked), so the checksums were read from the manifest job log, not from downloaded files.
