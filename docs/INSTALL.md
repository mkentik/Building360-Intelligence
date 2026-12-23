# Install and run: Building360 Intelligence V4.0 RC2 (demo)

All packages run a local demo with synthetic data. They make no network calls. Data stays on the device, encrypted (AES-256-GCM). Sign in with a demo account (see `docs/USER_GUIDE_EN.md`, section 0).

## 1. Web app / PWA from source

Requirements: Node.js 22.22.2+ or 24.15+, pnpm 12.30.1.

```
pnpm install --frozen-lockfile
pnpm run check            # lint, typecheck, tests, build
cd apps/web && pnpm exec vite preview --port 4173
```

Open http://localhost:4173. In Chrome or Edge, the address bar offers "Install app". After the first visit the app shell works offline.

Python reference tests (no dependencies): `python3 -m unittest discover -s tests -v`.

## 2. Linux

- AppImage: `chmod +x Building360-RC2-demo-linux-x86_64.AppImage`, then run it.
- tar.gz: extract, then run `building360-demo` inside the folder.

## 3. Windows (unsigned, not tested on Windows)

Extract `Building360-RC2-demo-win-x64.zip` and run `Building360 Intelligence RC2 Demo.exe`. Windows SmartScreen warns about an unknown publisher because the file is not signed. Signing needs a code-signing certificate, which is a cost and an owner decision.

## 4. macOS (unsigned, not notarized, not tested on macOS)

Extract `Building360-RC2-demo-mac-x64.zip`. Gatekeeper blocks unsigned apps. To open it for testing: Control-click the app, choose Open, then confirm. This build is for Intel Macs (x64). Apple Silicon runs it through Rosetta.

## 5. Rebuild the desktop packages

```
cd packaging/desktop
npm ci
npm run dist:linux     # AppImage and tar.gz
npm run dist:win       # zip (unsigned)
npm run dist:mac       # dmg/zip (unsigned; dmg needs macOS)
# Used for the RC2 macOS zip built on Linux: npx electron-builder --mac zip --x64 --publish never
```

`copy-web.cjs` builds nothing. Run `pnpm run build` at the repository root first.

Browser suite: serve `apps/web/dist` with `vite preview --port 4173`, then `node scripts/rc2-browser-e2e.cjs` (310 checks).

Smoke test of a packaged Linux build (needs the global Playwright and a display or `xvfb-run`; 13 checks):
`xvfb-run -a node smoke-test.cjs release/linux-unpacked/building360-demo`

## 6. Android (debug APK built)

Install the file `Building360-RC2-demo-android-debug.apk` on a device with "Install unknown apps" allowed for the file manager, or with `adb install -r Building360-RC2-demo-android-debug.apk`. The APK is signed with the Android debug certificate only. Play Protect may warn. It makes no network requests and asks for no permissions. **It has not been run on a device or emulator yet.**

Rebuild (needs the Android SDK, JDK 21 and network access to `dl.google.com`; use Node 24 for `cap sync`):

```
cd packaging/mobile
npm ci
npx cap sync android          # must run under Node 24 (the CLI needs Node 24 or newer)
cd android && ./gradlew assembleDebug
```

The APK appears in `android/app/build/outputs/apk/debug/`. A release APK or AAB needs your own signing key (`keytool -genkeypair ...`) and a signing config that is not committed. Publishing to Google Play needs owner authorization.

## 7. iOS / iPadOS (project prepared, not built)

Needs a Mac with Xcode 16 or newer. For the simulator:

```
cd packaging/mobile
npm ci && npx cap sync ios       # Node 24
./ios/build-ios.sh simulator
```

For a device or an archive, open `ios/App/App.xcodeproj`, choose your signing team (an Apple developer account is required), then run `TEAM_ID=<your team id> ./ios/build-ios.sh archive` and follow the printed export step (copy `ios/ExportOptions.plist.example` to `ios/ExportOptions.plist` and set the team id). Publishing to TestFlight or the App Store needs owner authorization.

Before the first App Store Connect upload, the owner must decide the export-compliance answer (`ITSAppUsesNonExemptEncryption`). The app uses AES-256-GCM and PBKDF2 through the system WebView. The key is left unset on purpose. A `PrivacyInfo.xcprivacy` privacy manifest is included (no tracking, no collected data).

## 8. Reset the demo

More > Status > Reset demo data, or clear the site data in the browser. Clearing site data also removes the device key, so old encrypted data cannot be read afterwards. That is intended.
