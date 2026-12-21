# Platform build instructions (RC3)

The main delivery is the GitHub Actions run `RC3 release artifacts`. Each artifact name carries the flavor (`demo` or `production`). The `manifest` job lists every file with its SHA-256 and the exact commit.

## Flavors
- **demo**: synthetic data, demo accounts, persona switching. Never use with real data.
- **production**: no demo accounts, no codes filled in, no persona switching. It fails closed when the backend is not reachable.

## Web or PWA
```
pnpm install --frozen-lockfile
VITE_APP_MODE=production VITE_SUPABASE_URL=https://<ref>.supabase.co VITE_SUPABASE_ANON_KEY=<anon key> pnpm --filter @b360/web build
```
Serve `apps/web/dist` over HTTPS. For demo use `VITE_APP_MODE=demo`. Check the result with `pnpm run check:bundle`.

## Android
Needs Node 24, JDK 21, Android SDK. From `packaging/mobile`: `npx cap sync android`, then for production `node ../set-production-flavor.cjs android`, then `./gradlew assembleDebug` in `android/`. The APK is a debug build, signed with a debug key. It was never run on a device.

## Windows and macOS (Electron)
In `packaging/desktop`: `B360_BACKEND_ORIGIN=https://<ref>.supabase.co node copy-web.cjs`, then `npx electron-builder --win zip nsis` (Windows) or `--mac zip`. Packages are unsigned. Windows SmartScreen will warn. macOS is not notarized.

## iOS
Not built. `packaging/mobile/build-ios.sh` documents the steps and needs a Mac with Xcode. Apple encryption export compliance (`ITSAppUsesNonExemptEncryption`) is **left unset on purpose and pending verification**.
