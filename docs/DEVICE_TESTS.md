# Tests on real phones and tablets

Status: **not done yet**. Fill in the table at the end. A feature counts as tested on a device only with a filled line.

## Before you start
- Address: https://mkentik.github.io/Building360-Intelligence/ . It works after the owner has switched GitHub Pages on:
  1. Repository **Settings > Pages > Build and deployment > Source: GitHub Actions**.
  2. Repository **Settings > Environments > github-pages > Deployment branches and tags**: add `claude/practical-turing-omofov`.
  3. **Actions > Staging web app (GitHub Pages)** > open the newest run > **Re-run all jobs**. (The button "Run workflow" exists only for workflows on `main`.)
- To take it offline: **Settings > Pages > Unpublish site**.
- Two synthetic accounts: a building administrator and a resident. The owner has them in a private file. They are not in this repository.
- An authenticator app on the phone (Google Authenticator, Apple Passwords or similar).
- **Never type real names, addresses, amounts or messages.** The address is public. Only the accounts protect the data.

Use the administrator on a computer and the resident on the phone. The administrator sends, the phone receives.

## Install
| Device | Steps |
|---|---|
| Android, web app | Chrome > open the address > menu > **Install app** (or Add to Home screen). Open it from the icon. |
| iPhone and iPad, iOS or iPadOS 16.4 or later | **Safari** > open the address > Share > **Add to Home Screen**. Open it **from the icon**. Notifications do not exist inside the Safari tab. |
| Android, APK | Copy the staging APK to the phone and open it. Android asks for permission to install from this source. Notifications need `FIREBASE_SETUP.md` first. |

Then sign in as the resident, open **Notification settings**, choose **Turn on** and allow it.

## Steps
Each time the administrator opens the conversation with the resident (Messages > New conversation) and sends the text of the step.

| # | Phone | Administrator sends | Expected |
|---|---|---|---|
| 1 | App open on the conversation | `T1` | It appears without a reload. The administrator sees Delivered, then Read. |
| 2 | Another app in front | `T2` | A notification. It shows no sender and no text. |
| 3 | App closed: swiped away from the recent apps | `T3` | A notification. |
| 4 | Screen locked for 2 minutes | `T4` | A notification on the lock screen without `T4` and without a name. |
| 5 | Screen locked for 30 minutes, no charger | `T5` | It arrives. Write down the delay. |
| 6 | Tap the notification of step 4 or 5 | | The app opens. After the sign-in, if it asks, the conversation is open. |
| 7 | Flight mode on. The resident writes `T7a` and `T7b` | | Both wait and are marked as waiting. |
| 8 | Close the app, open it, flight mode off | | `T7a` and `T7b` arrive once each, in this order. |
| 9 | Flight mode on, app closed | `T9` | Nothing. After flight mode goes off, one notification arrives. |
| 10 | Phone restarted, app not opened | `T10` | After the first unlock the notification arrives. |
| 11 | Sign out | `T11` | **No** notification. |

If a notification is missing: check that the phone allows notifications for the app and that Focus or Do Not Disturb is off. On Android check that battery saving does not restrict Chrome or the app. "Force stop" in the Android settings blocks all notifications until the app is opened again; that is Android's rule.

If the sign-in says that the network changed, try again or use Wi-Fi.

## Delivery on the server
Every delivery has a record: time sent, answer of the push service and time of arrival on the device. Compare it with your table, so a late notification can be told apart from a lost one.

## Results
| Date | Device and system version | Web app or APK | 1 | 2 | 3 | 4 | 5 (delay) | 6 | 7 | 8 | 9 | 10 | 11 | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| | Android | web app | | | | | | | | | | | | |
| | Android | APK | | | | | | | | | | | | |
| | iPhone | web app | | | | | | | | | | | | |
| | iPad | web app | | | | | | | | | | | | |

## Already tested without a phone
- Steps 1, 3, 6, 7, 8 and 11 with these two accounts in desktop Chromium under the same folder name, with Google's real push service (18 of 18 checks). One earlier run missed one check: the test did not find the notification in the browser's list after a restart, while the server had its delivery confirmation.
- The Android app on emulators with Android 14 and 16: background, closed, locked and asleep, tap, signed out (7 of 7 checks). The test played Google's part.
