# Install and run: Building360 Intelligence V4.0 RC1 (demo)

All packages run a local demo with synthetic data. They make no network calls. Data stays on the device (browser storage).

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

- AppImage: `chmod +x Building360-RC1-demo-linux-x86_64.AppImage`, then run it.
- tar.gz: extract, then run `building360-demo` inside the folder.

## 3. Windows (unsigned, not tested on Windows)

Extract `Building360-RC1-demo-win-x64.zip` and run `Building360 Intelligence RC1 Demo.exe`. Windows SmartScreen warns about an unknown publisher because the file is not signed. Signing needs a code-signing certificate, which is a cost and an owner decision.

## 4. macOS (unsigned, not notarized, not tested on macOS)

Extract `Building360-RC1-demo-mac-x64.zip`. Gatekeeper blocks unsigned apps. To open it for testing: Control-click the app, choose Open, then confirm. This build is for Intel Macs (x64). Apple Silicon runs it through Rosetta.

## 5. Rebuild the desktop packages

```
cd packaging/desktop
npm ci
npm run dist:linux     # AppImage and tar.gz
npm run dist:win       # zip (unsigned)
npm run dist:mac       # dmg/zip (unsigned; dmg needs macOS)
```

`copy-web.cjs` builds nothing. Run `pnpm run build` at the repository root first.

Smoke test of a packaged Linux build (needs the global Playwright and a display or `xvfb-run`):
`xvfb-run -a node smoke-test.cjs release/linux-unpacked/building360-demo`

## 6. Android (project only, APK not built)

```
cd packaging/mobile
npm ci
npm run sync
npm run apk:debug      # needs Android SDK and network access to dl.google.com
```

The debug APK appears in `android/app/build/outputs/apk/debug/`. A release APK or AAB needs a signing key. Publishing to Google Play needs owner authorization.

## 7. iOS / iPadOS (project only, not built)

On a Mac with Xcode: `cd packaging/mobile && npm ci && npm run sync && npx cap open ios`. Building for a device needs an Apple developer account and a signing team. Publishing to the App Store needs owner authorization.

## 8. Reset the demo

More > Status > Reset demo data, or clear the site data in the browser.
