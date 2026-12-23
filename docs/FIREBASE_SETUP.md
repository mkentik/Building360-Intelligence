# Notifications inside the Android app: Firebase setup

Cost: 0. Use the free **Spark** plan. Do not add a billing account. Cloud Messaging has no charge.
Without these steps the app works, and says that notifications are not set up.

## Package IDs (checked)
| Package | ID | Firebase app |
|---|---|---|
| Staging | `com.mkentik.building360.staging` | **create this one now** |
| Production | `com.mkentik.building360` | later, in a separate Firebase project |
| Demo | `com.mkentik.building360.demo` | never: it has no network access |

The staging ID was read from the built APK with `aapt2`, and it is the same in `packaging/set-flavor.cjs`, `build.gradle` and `capacitor.config.json`.
The production ID is a proposal. Nobody checked that it is free in Google Play. It cannot change after the first store upload, so decide on it before you register it.
`demo.building360.intelligence` is an internal code name. Do not type it into Firebase.

## Steps
1. Open https://console.firebase.google.com and choose **Create a project**. Name: for example `building360-staging`. Turn Google Analytics **off**.
2. In the project choose **Add app > Android**. Package name: `com.mkentik.building360.staging`. Leave the SHA-1 field empty. Register.
3. Download `google-services.json`. Skip the other steps on that page; the code is already in the app.
4. GitHub, this repository: **Settings > Secrets and variables > Actions > New repository secret**. Name: `B360_GOOGLE_SERVICES_JSON`. Value: the whole content of the file.
5. Make the key for the server, with the right to send messages and nothing else. Open https://console.cloud.google.com and select the same project. **IAM & Admin > Service accounts > Create service account**, name `b360-push`, role **Firebase Cloud Messaging API Admin**. Then open it: **Keys > Add key > Create new key > JSON**.
6. Supabase, project `ncekzufwoplgoozqpfob`: **Edge Functions > Secrets**. Name: `FCM_SERVICE_ACCOUNT`. Value: the whole content of the JSON key.
7. Delete the JSON key from your computer. It is a password. Never send it by chat or email and never put it in the repository.
8. GitHub: **Actions > RC3 release artifacts** > open the newest run > **Re-run all jobs**. Then download `rc3-android-staging`.
9. On the phone, **uninstall the older staging app first**. Test builds get a new test signature each time, and Android refuses an update with another signature.

## How to see that it works
- The app shows a **Turn on** button under Messages > Notification settings.
- After a test message, **Reports and usage** counts it as delivered.
- If the Firebase file lacks the package ID, the build prints a warning and makes the app without notifications.

## To undo
Delete the two secrets, delete the service account key in Google Cloud, and delete the Firebase project.
