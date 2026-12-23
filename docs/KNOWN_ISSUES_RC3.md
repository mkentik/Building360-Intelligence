# Known issues (RC3)

## Blocked or needing the owner
- A Supabase Free Tier staging project exists (see `FINAL_BETA_STATUS.md`). A production project does not. Production mode against a production project needs the owner to create it and set two repository variables.
- Apple export compliance is pending verification. No iOS build.
- Windows and macOS packages are unsigned. No code-signing certificate was bought.
- Real payments, e-invoicing, bank feeds, OCR, search service and AI are not connected. Payments are sandbox only. AI is simulated.

## Not implemented or incomplete
- 56 of 432 features are Not implemented, 111 are Implemented but not fully tested, 5 Simulated, 4 Blocked, 256 Implemented and tested (see `FEATURE_COVERAGE_RC3.md`). Implemented and tested means tested with synthetic data. It does not mean ready for production.
- Resident messaging and statements: server, client store, resident screen and management screen exist and are tested with a fake server and with the live staging project (store and RPC level). The screens were not exercised against the live staging project in a browser.
- Connect: Web Push was tested in Chromium on Linux only, not on an Android phone, iPhone or iPad. Push inside the Android APK is built and tested on emulators (Android 14 and 16, 7 of 7 checks), but Google's delivery to a phone is not, because the owner's Firebase project is missing. Native iOS push needs a paid Apple account. The file check reads the structure of a file; it is not a signature antivirus. Automatic deletion exists and is off until a company administrator sets it. Invitation emails are not sent, and the app does not prove that an email address belongs to the invited person. The demo build has no Connect, because it has no server. See `CONNECT.md`.
- Ledger synchronization is polling of a version number every 15 seconds. A conflict reloads the server version. There is no merge.
- The server recomputes allocations, treasury checks and ledger balances (migrations 7 and 9). Other business rules run in the client core only (see `DEPLOYMENT_SUPABASE.md`).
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

## Structure feature (Final Beta)

* Platform and Company admin screens now run against the live server in production mode (migration 8, see docs/PRODUCTION_WIRING.md). Limits: a platform operator needs a row in `platform_operators` inserted in SQL by the project owner; creating a company needs an account that already exists; the production store still has no in-browser portfolio object (consolidated reports across buildings are demo only).
* The server now recomputes every allocation method (single equal or weighted, mixed, fixed plus remainder, explicit, measured, manager exemptions with mid-period policies, rotation). Evidence: 400-case differential test (`supabase/tests/60_allocation.sql`, `packages/domain/src/serverParity.test.ts`). Known limit: the explicit split across a manager change inside one month is refused, not split.
* The macOS and iOS packages are unsigned, not notarized and were never run on a Mac, iPhone or iPad. The iOS job builds for the simulator and zips the Xcode project. A signed device build needs an Apple developer account (not purchased).
* The structure wizard and the setup, payments, contracts and incident screens ran in a real browser (demo build). The platform operator screen is tested in jsdom only.
* Photographs are references only. Equipment and meter editing are not in the wizard.
* Excel import tested on two synthetic workbooks only.

## Order 4
See the "Open" list in `ORDER4_COMPETITIVE_UX_FINANCE.md`.
- Sign-in on a phone network that changes its address: the app asks for a new challenge up to four times and then says that the network changed. Found in the rehearsal of the phone test.
- The staging web address on GitHub Pages cannot send HTTP security headers. The page has its policy inside, refuses to run inside another site, and asks search engines not to list it. A production host must send the headers of `_headers`.
- Android 14 system behaviour, not fixable in the app: when Google Play services restarts or updates itself, Android closes the open app and the home screen shows. Cause, measured on 22 December 2026: every app with a web view holds a connection to the font provider of Play services there. An app with only an empty web view was closed in 10 of 10 restarts, an app without a web view in 0 of 10. On Android 16 nothing is closed. This was the reason for the rare failure of the emulator test. The next start works, and the messages stay on the server. The emulator test restarts Play services on purpose and opens the app again.
- Fixed, 22 December 2026: Chromium lost a notification from its list when the app read the list while the notification was being shown. The notification stayed on the screen. The service worker now does both one after the other. `scripts/notification-order-e2e.cjs` shows the loss with `--old` and none without it.
- Alerts about the budget and the cash are shown on the screen Reports > Alerts. They send no push. The annual budget is not split by month, so a service with one large yearly bill can warn early in the year.
- `scripts/rc1-browser-e2e.cjs` belongs to RC1 and does not run on the present screens: it looks for a "Theme" field that was moved. It is not counted as evidence for RC3. The suites `rc2`, `structure`, `order5` and `connect` cover the present screens.
- Fixed, 22 December 2026: the app took "today" from UTC. Between midnight and 02:00 (03:00 in summer) in Athens it showed the day before and refused a payment with the correct date. It now uses the time zone of the building, also in the annual statement. The database still compares membership dates with the UTC date, so access of a new or ended membership can change up to 3 hours after midnight in Athens.
- Fixed, 22 December 2026: 14 actions that need a reason or evidence changed the data first and refused afterwards. A refused action now changes nothing (`atomic.test.ts`, `procurement.test.ts`, `enterprise.test.ts`).
- Fixed, 22 December 2026: debt plans, terms and maintenance dates that start on the 29th to 31st got dates that do not exist, for example 31 February.
- Fixed, 22 December 2026: a rule by thousandths with an excluded unit stopped the whole month, because the form asked for the total of all units. The form now works out the total of the units that take part.
- Fixed, 23 December 2026: access that ended could not be given again with the same start date. Now only active access must be unique. Every ended access stays in the history; an invitation no longer erases the end of an old one (migration 13).
- Announcements reach residents on the server since migration 13: audience, dates and drafts are decided there. The management sees how many residents confirmed, without names. Debt plans still live only in the management workspace.
- The hourly job sends the notice of a scheduled announcement within one hour after 08:00. When the job does not run, the notice comes with the next save of the building.
- Fixed, 23 December 2026: more than 40 tested functions had no form on any screen, so only demo data could fill those screens. Forms now exist for equipment, plans, parts, facilities, booking hours, parking, suppliers, certificates, quote requests, quotes, reviews, recurring expenses, budget, corrections, credit refunds, reserves, projects, meters, charging sessions, the order of managers, owners, tenants and document versions.
- Still without a screen: the regional pack (time zone, currency), switching a whole module off, unit type, delegation by a manager, groups of units inside a service rule, joint interest of several buildings.
- Automation rules run only when a person presses the button.
- Bookings: production bookings are on the server (migration 14). Facilities, opening hours and limits stay in the book. Older bookings that are only in the book still block their time. There is no fee, deposit, waiting list or approval of a booking. Bookings are deleted one year after their day. When the access of a resident ends, the future bookings of this person stay until the management cancels them.
- Debt reminders: the management presses the button; nothing is sent by email or SMS. The server computes the overdue amount of each person. A tenant is asked for charges for tenants that fell due since the start of the access; everything else goes to the owner. When the access of a tenant was given later than the real start of the lease, older tenant charges go to the owner: enter the correct start date. This split is a rule of the software, not legal advice. A credit of the unit that is not yet applied to a charge is not subtracted. A resident without a sign-in receives nothing, and the list of the management says so.
- The demo workspaces keep bookings and reminders in the browser only.
- The list of services that a lease gives to the tenant is a record only. The payer of a charge comes from the service, not from the lease.
