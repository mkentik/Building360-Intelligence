// Temporary: which build holds the font provider of Play services, when, and does Android end the app with it?
const { execFileSync } = require('node:child_process');
const P = 'com.mkentik.building360.staging', C = `${P}/demo.building360.intelligence.MainActivity`;
const adb = (...a) => { try { return execFileSync('adb', a, { encoding: 'utf8', timeout: 90000, maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch (e) { return String(e.stdout || ''); } };
const sh = (c) => adb('shell', c); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const holds = () => sh('dumpsys activity providers').split(/\n(?= {2}\* ContentProviderRecord)/).filter((x) => x.includes(P) && /gms/.test(x.split('\n')[0])).map((x) => `${/\{\S+ \S+ (\S+?)\}/.exec(x)?.[1]} ${(x.match(new RegExp(`.*${P}.*`, 'g')) || []).map((y) => y.trim()).join(' | ')}`);
(async () => {
  console.log('PROBE webview', sh('dumpsys webviewupdate | grep -i "current webview"'));
  for (const apk of process.argv.slice(2)) {
    adb('uninstall', P); console.log(apk, adb('install', '-r', apk).split('\n').pop());
    sh(`am start -W -n ${C}`); await wait(6000);
    let ended = 0, held = 0; const N = 10;
    for (let i = 0; i < N; i++) {
      const d = 500 + (i % 5) * 1200;
      sh(`am force-stop ${P}`); await wait(2500); sh('logcat -c'); sh(`am start -W -n ${C}`); await wait(d);
      const h = holds(); if (h.length) held++;
      const pid = sh(`pidof ${P}`); sh('am force-stop com.google.android.gms'); await wait(1800);
      const now = sh(`pidof ${P}`); const why = sh(`logcat -d | grep "Killing.*${P}"`);
      if (now !== pid || why) ended++;
      if (h.length || now !== pid || why) console.log(`${apk} +${d} ms after start: holds ${JSON.stringify(h).slice(0, 300)}; ended: ${now !== pid}; ${why.slice(0, 260)}`);
    }
    // The way of the other test: the app was already open and comes to the front again.
    sh(`am force-stop ${P}`); await wait(1500); sh(`am start -W -n ${C}`); await wait(5000); sh('input keyevent HOME'); await wait(1500); sh(`am start -W -n ${C}`); await wait(5000);
    const p0 = sh(`pidof ${P}`), h0 = holds(); sh('am force-stop com.google.android.gms'); await wait(4000);
    console.log(`PROBE ${apk}: already open: holds ${JSON.stringify(h0).slice(0, 200)}; ended: ${sh(`pidof ${P}`) !== p0}`);
    console.log(`PROBE ${apk}: held the provider in ${held} of ${N}, ended by Android in ${ended} of ${N}`);
  }
})();
