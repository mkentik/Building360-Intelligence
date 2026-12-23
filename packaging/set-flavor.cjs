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
if (F.net) {
  // Notifications (Firebase Cloud Messaging). Without the owner's google-services.json the code is there but reports "not configured".
  const PUSH = `
        <service android:name=".PushService" android:exported="false">
            <intent-filter><action android:name="com.google.firebase.MESSAGING_EVENT" /></intent-filter>
        </service>
        <!-- No address at Google before the person turns notifications on. No analytics. -->
        <meta-data android:name="firebase_messaging_auto_init_enabled" android:value="false" />
        <meta-data android:name="firebase_analytics_collection_deactivated" android:value="true" />
    </application>
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />`;
  edit('mobile/android/app/src/main/AndroidManifest.xml', (s) => (s.includes('.PushService') ? s : s.replace(/\n {4}<\/application>/, PUSH)));
  edit('mobile/android/gradle.properties', (s) => `${s.trimEnd()}\nb360Push=true\n`);
  const server = process.env.VITE_SUPABASE_URL || '';
  if (server && !/^https:\/\/[a-z0-9.-]+$/.test(server)) { console.error('VITE_SUPABASE_URL must be an https address without a path'); process.exit(1); }
  if (server) edit('mobile/android/app/src/push/res/values/push.xml', (s) => s.replace(/(name="b360_server"[^>]*>)[^<]*/, `$1${server}`));
  if (process.env.GOOGLE_SERVICES_JSON) {
    // One file can hold several apps. A file without this package id would stop the build, so it is left out with a clear message.
    let ids;
    try { ids = JSON.parse(process.env.GOOGLE_SERVICES_JSON).client.map((c) => c.client_info.android_client_info.package_name); } catch { console.error('GOOGLE_SERVICES_JSON is not a google-services.json file'); process.exit(1); }
    if (ids.includes(F.id)) fs.writeFileSync(path.join(__dirname, 'mobile/android/app/google-services.json'), process.env.GOOGLE_SERVICES_JSON);
    else console.log(`::warning::The Firebase file has no app ${F.id} (it has: ${ids.join(', ')}). This package is built without notifications.`);
  }
}
if (F.net) edit('mobile/android/app/src/main/AndroidManifest.xml', (s) => (s.includes('android.permission.INTERNET') ? s : s.replace(/<application/, '<uses-permission android:name="android.permission.INTERNET" />\n\n    <application')));
console.log('flavor', flavor, F.id);
