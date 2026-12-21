// Turns the wrapper sources in this checkout into one flavor. Build machine only: never commit the result.
//   node packaging/set-flavor.cjs demo|staging|production
// demo       com.mkentik.building360.demo     synthetic data, no network permission on Android
// staging    com.mkentik.building360.staging  server mode, points at the staging backend, INTERNET permission
// production com.mkentik.building360         server mode, INTERNET permission. PROPOSED id: availability in Google Play and the
//            Apple Developer portal was NOT verified (no store account was used). Verify before the first store upload.
// The Android Java package (namespace) stays demo.building360.intelligence: it is a code detail and does not appear to users.
const fs = require('fs');
const path = require('path');
const flavor = process.argv[2];
const F = {
  demo: { id: 'com.mkentik.building360.demo', name: 'Building360 RC3 Demo', slug: 'demo', desktopName: 'Building360 Intelligence RC3 Demo', net: false },
  staging: { id: 'com.mkentik.building360.staging', name: 'Building360 Staging', slug: 'staging', desktopName: 'Building360 Intelligence RC3 Staging', net: true },
  production: { id: 'com.mkentik.building360', name: 'Building360 Intelligence', slug: 'production', desktopName: 'Building360 Intelligence RC3', net: true },
}[flavor];
if (!F) { console.error('usage: node packaging/set-flavor.cjs demo|staging|production'); process.exit(2); }
const DEMO_ID = 'com.mkentik.building360.demo';
const edit = (p, fn, mustChange = true) => { const f = path.join(__dirname, p); const s = fs.readFileSync(f, 'utf8'); const t = fn(s); if (mustChange && s === t) { console.error('no change in', p); process.exit(1); } fs.writeFileSync(f, t); console.log('updated', p); };
const id = (s) => s.split(DEMO_ID).join(F.id);
const name = (s) => s.split('Building360 RC3 Demo').join(F.name);
if (F.slug !== 'demo') {
  edit('mobile/capacitor.config.json', (s) => name(id(s)));
  edit('mobile/android/app/build.gradle', id);
  edit('mobile/android/app/src/main/res/values/strings.xml', (s) => name(id(s)));
  edit('mobile/ios/App/App.xcodeproj/project.pbxproj', id);
  edit('mobile/ios/App/App/Info.plist', name);
  edit('desktop/package.json', (s) => id(s).replace('Building360 Intelligence RC3 Demo', F.desktopName).replace('Building360-RC3-demo-', `Building360-RC3-${F.slug}-`));
}
if (F.net) edit('mobile/android/app/src/main/AndroidManifest.xml', (s) => (s.includes('android.permission.INTERNET') ? s : s.replace(/<application/, '<uses-permission android:name="android.permission.INTERNET" />\n\n    <application')));
console.log('flavor', flavor, F.id);
