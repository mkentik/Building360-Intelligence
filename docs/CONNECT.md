# Building360 Connect

Connect extends M19 (community messaging) and M20 (announcements). It replaces the chat tab of the Community screen in the staging and production builds, so there is one chat module. The offline demo build has no server, so it keeps the old local chat and has no push.

## What works, and how it was checked
| Request | State | Evidence |
|---|---|---|
| Private and group messages in real time | Tested | `connect.live.test.ts` (two real staging accounts), `connect-browser-e2e.cjs` (two browser profiles), `91_connect.sql` |
| Building and service channels | Tested | same files; a contractor sees only channels where they were added |
| Attachments (JPEG, PNG, WebP, PDF, 5 MB, 5 per message) | Tested | private bucket, SHA-256 check on open, other residents refused. **No virus scanner.** Only type, size and first bytes are checked |
| Search, sent/delivered/read, unread counters | Tested | same files. In the building channel only a number of readers is shown, never names |
| Mute, block, report, moderation | Tested | `91_connect.sql`, `connect.test.tsx`, live test for block |
| Push in an installed or open PWA, also with the app closed | Tested in Chromium on Linux with the real Google push service | `connect-browser-e2e.cjs --push`, result in `screenshots/connect/evidence-push.json` |
| Push on an Android phone through the PWA | Same code path, **not tested on a phone** | needs a person with a phone |
| Push on iOS 16.4 or later through the PWA on the Home Screen | Implemented, **not tested** | needs a person with an iPhone |
| Push inside the Android APK | **Integration-ready, does not work yet** | the server part (`fcm.ts`) is written and never ran. It needs a free Firebase project of the owner. The app plugin is not added: without the Firebase file the app stops at start |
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
15 of 15 checks passed. With no window open, the notification arrived about 0.6 seconds after the send. With the whole browser of the receiver switched off, it arrived after the browser started again, and the server showed `delivered`.

The test container closes Google's port 5228, so the browser used Google's second port, 443. A brand new browser profile registers itself at Google twice in its first seconds, and the first address stops working. The test waits 12 seconds and turns notifications on again. The app repairs a changed address at each sign-in.

## Security
- All access goes through server functions that check company, building, role, dates and the second sign-in step. Tables have RLS enabled and forced, with no direct rights. `anon` can execute nothing.
- The live connection carries only "something changed". The text always comes through the checked functions.
- Management, auditors and company administrators cannot read private channels. A moderator sees only the reported message.
- The push worker (Edge Function) accepts only calls with a secret that lives in the database. The VAPID private key is in the database, never in the repository or in an app. Messages are encrypted for the device (RFC 8291).
- The server sends only to known push services, so it cannot be used to call other addresses.
- Signing out does not turn push off. The screen says so. A device that a second person uses moves to that person at sign-in.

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
4. Decide on a virus scanner and on how long messages and files are kept. There is no automatic deletion.
5. For push inside the APK: create the free Firebase project, add `google-services.json` to the build and the service account to the function secret `FCM_SERVICE_ACCOUNT`.

## Run the tests
`bash supabase/tests/run.sh` (SQL), `pnpm run check`, and with the private staging settings `src/connect.live.test.ts` and `node scripts/connect-browser-e2e.cjs [--push]`.
