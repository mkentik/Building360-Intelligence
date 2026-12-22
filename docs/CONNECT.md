# Building360 Connect

Connect extends M19 (community messaging) and M20 (announcements). It replaces the chat tab of the Community screen in the staging and production builds, so there is one chat module. The offline demo build has no server, so it keeps the old local chat and has no push.

## What works, and how it was checked
| Request | State | Evidence |
|---|---|---|
| Private and group messages in real time | Tested | `connect.live.test.ts` (two real staging accounts), `connect-browser-e2e.cjs` (two browser profiles), `91_connect.sql` |
| Building and service channels | Tested | same files; a contractor sees only channels where they were added |
| Attachments (JPEG, PNG, WebP, PDF, 5 MB, 5 per message) | Tested | private bucket, SHA-256 check on open, other residents refused. See "Files" below. **Not a signature antivirus** |
| Search, sent/delivered/read, unread counters | Tested | same files. In the building channel only a number of readers is shown, never names |
| Mute, block, report, moderation | Tested | `91_connect.sql`, `connect.test.tsx`, live test for block |
| Push in an installed or open PWA, also with the app closed | Tested in Chromium on Linux with the real Google push service | `connect-browser-e2e.cjs --push`, result in `screenshots/connect/evidence-push.json` |
| Push on an Android phone through the installed PWA | Same code path, **not tested on a phone** | see "Tests on real devices" |
| Push on iPhone and iPad (16.4 or later) through the PWA on the Home Screen | Implemented, **not tested** | see "Tests on real devices" |
| Push inside the Android APK | **Built. Tested on emulators except for the delivery by Google** | `android-push-e2e.cjs` on Android 14 and 16: 7 of 7 checks passed on each. With the app in the background, closed, and on a locked sleeping phone the notification arrives once. The lock screen shows the app name only, also when opened wider. A tap leads to the sign-in and says that a notification waits. After the switch-off nothing arrives. The test plays Google's part. Real delivery needs the owner's free Firebase project. A tap on a folded group of several notifications opens the app without a target; that is Android's own group |
| Push inside a native iOS app | **Blocked** | needs a paid Apple Developer account (USD 99 per year) |
| Notifications for messages, expenses, payments, approvals, meetings, votes, maintenance, emergencies | Tested in SQL for every kind; emergency and statement also live | `91_connect.sql`, `connect.live.test.ts` |
| Links to the right screen | Tested | `connect.test.tsx`, browser test. The link has ids only and works after sign-in |
| Preferences and quiet hours | Tested | `91_connect.sql` (midnight and summer time), `connect.test.tsx`. Emergency notices ignore quiet hours and cannot be turned off |
| Offline queue and synchronisation | Tested | browser test: network off, app closed, app opened again. The queue is encrypted on the device |
| Private lock screen | Tested | the push has no sender, building, amount or text, unless the person turns previews on |
| Delivery tracking, retries, no duplicates | Tested | states queued, sending, sent, delivered, failed, expired, dropped; 6 retries; one row per notification and device |
| Quotas and cost protection | Tested | see below |

"Two devices" in the tests means two separate browser profiles on one computer. No physical phone was used.

## Results of the browser test (staging, 2026-12-22)
18 of 18 checks passed, now with a photo that loses its hidden data, a payment declaration between two accounts, and the sign-out. With no window open, the notification arrived about 1 second after the send. After the sign-out nothing arrived. With the whole browser of the receiver switched off, it arrived after the browser started again, and the server showed `delivered`.

The test container closes Google's port 5228, so the browser used Google's second port, 443. A brand new browser profile registers itself at Google twice in its first seconds, and the first address stops working. The test waits 12 seconds and turns notifications on again. The app repairs a changed address at each sign-in.

## Security
- All access goes through server functions that check company, building, role, dates and the second sign-in step. Tables have RLS enabled and forced, with no direct rights. `anon` can execute nothing.
- The live connection carries only "something changed". The text always comes through the checked functions.
- Management, auditors and company administrators cannot read private channels. A moderator sees only the reported message.
- The push worker (Edge Function) accepts only calls with a secret that lives in the database. The VAPID private key is in the database, never in the repository or in an app. Messages are encrypted for the device (RFC 8291).
- The server sends only to known push services, so it cannot be used to call other addresses.
- Signing out turns push off on this device: the server forgets the device, and the device gives up its address. A person can choose "Keep them on after I sign out" in the settings. A device that a second person uses moves to that person at sign-in.

## Limits per company (editable by the project owner in SQL, table `b360.connect_limits`)
| Limit | Default |
|---|---:|
| Messages per day | 2,000 |
| Pushes per day | 5,000 |
| File space | 100 MB |
| Messages per person per minute | 20 |

These defaults are assumptions chosen for the Supabase Free Tier, not measured demand. Cost today: 0. The free tier limits of Supabase apply to all companies together, so many active companies will need a paid plan. That is an owner decision.

## Before production
1. Set a real contact for push services: `update b360.connect_config set contact = 'mailto:...'`. The current value is a placeholder, and Apple can refuse it.
2. Set `push_url` to the address of the deployed `connect-push` function.
3. Test on one Android phone and one iPhone.
4. Decide how long messages and files are kept. Automatic deletion exists but is off, because it cannot be undone.
5. For push inside the APK, create a free Firebase project with one Android app per package name (`com.mkentik.building360.staging`, `com.mkentik.building360`). Put the content of `google-services.json` in the GitHub secret `B360_GOOGLE_SERVICES_JSON`, and the service account JSON in the Supabase function secret `FCM_SERVICE_ACCOUNT`. Never commit either file.

## Files: what the check does and does not do
The device and then the server (`inspect.ts`, the same code) read the whole file. They refuse a file when its structure does not match its type, when a PDF has scripts, launch actions, embedded files, forms that send data or encryption, when anything follows the end of the file, and when an image has unreasonable dimensions. Plain web links in a PDF stay allowed. A file that the server has not checked cannot be sent or opened. The SHA-256 of a refused file goes on a block list. Photos lose place, camera and comments before the upload.

This is not an antivirus with signatures. A new attack inside a valid image can pass. The app never runs a file; it opens it in the browser's own viewer.

**Retention.** A company administrator sets days for messages and files, and can stop all deletion (hold). Both are off by default.

## Payment declarations and invitations
- A resident declares a payment (amount, date, method, reference). It posts nothing. The management records a new payment or links an existing one with the same unit and amount, or refuses with a reason. One declaration can lead to one payment only.
- A manager invites owners, tenants, contractors and committee voters; a company administrator also invites staff. The code is shown once, works once, for one email, and expires. The app sends no email. Nobody proves by email that the address belongs to the person: give the code in person.
- An invited person makes the account with the code (function `onboard`), sets up the second sign-in step, and only then gets the access.

## Tests on real devices (still open)
Use the staging web address and a synthetic account on each device.
1. Android phone, Chrome: install the app, sign in, turn notifications on. Close the app, lock the phone, send a message from another account. Expect a notification without sender or text. Tap it, sign in, and the conversation opens.
2. iPhone, then iPad, 16.4 or later, Safari: Share, Add to Home Screen, open from the icon, then the same steps.
3. On each: sign out, send again, expect nothing.

## Run the tests
`bash supabase/tests/run.sh` (SQL), `pnpm run check`, and with the private staging settings `src/connect.live.test.ts` and `node scripts/connect-browser-e2e.cjs [--push]`.
