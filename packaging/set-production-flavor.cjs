// Turns the Android/iOS/desktop wrapper sources in this checkout into the PRODUCTION flavor (build machine only, never commit the result).
// Changes: app name without "Demo", and on Android the INTERNET permission (the demo flavor has none and cannot reach any server).
// Usage: node packaging/set-production-flavor.cjs
const fs = require('fs');
const path = require('path');
const rewrite = (p, fn) => { const f = path.join(__dirname, p); const s = fs.readFileSync(f, 'utf8'); const t = fn(s); if (s === t) { console.error('no change in', p); process.exit(1); } fs.writeFileSync(f, t); console.log('updated', p); };
const name = (s) => s.replace(/Building360 RC3 Demo/g, 'Building360 Intelligence');
for (const p of ['mobile/capacitor.config.json', 'mobile/android/app/src/main/res/values/strings.xml', 'mobile/ios/App/App/Info.plist']) rewrite(p, name);
rewrite('desktop/package.json', (s) => s.replace('Building360 Intelligence RC3 Demo', 'Building360 Intelligence RC3').replace('Building360-RC3-demo-', 'Building360-RC3-production-').replace('"appId": "demo.building360.intelligence"', '"appId": "app.building360.intelligence"'));
rewrite('mobile/android/app/src/main/AndroidManifest.xml', (s) => (s.includes('android.permission.INTERNET') ? s : s.replace(/<application/, '<uses-permission android:name="android.permission.INTERNET" />\n\n    <application')));
