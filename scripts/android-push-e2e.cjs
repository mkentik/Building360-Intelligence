// Native Android notifications on an emulator: app in the background, app closed, phone locked and asleep, tap, sign-out.
// The test plays the part of Google Play services: it hands a message to the REAL Firebase receiver inside the app, with the same
// system broadcast. So it proves everything on the phone. It does not prove the way from Google to the phone: that needs the owner's
// Firebase project. Needs `adb` with one emulator (google_apis image, `adb root` works) and the staging APK built with synthetic settings.
//   node scripts/android-push-e2e.cjs app-debug.apk [folder for screenshots]
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const APK = process.argv[2], OUT = process.argv[3] || 'out-android-push', PKG = 'com.mkentik.building360.staging', PIN = '1234';
mkdirSync(OUT, { recursive: true });
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', maxBuffer: 64e6, timeout: 60000 });
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const sh = (c) => adb('shell', c).trim();
const quiet = (c) => { try { return sh(c); } catch { return ''; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 30000) => { const end = Date.now() + ms; for (;;) { let r = null; try { r = await fn(); } catch { /* next try */ } if (r) return r; if (Date.now() > end) throw new Error(`timeout: ${what}`); await wait(700); } };
const running = () => quiet(`pidof ${PKG}`) !== '';
let dumped = '';
const screen = () => { dumped = sh('rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml 2>&1; true'); return sh('cat /sdcard/ui.xml').replace(/&amp;/g, '&').replace(/&#10;/g, ' '); };
const shot = (name) => { try { writeFileSync(join(OUT, `${name}.png`), execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 64e6, timeout: 30000 })); } catch { /* the picture is extra */ } };
/** The notifications of the app that Android holds right now. */
const shown = () => sh('dumpsys notification --noredact').split(/\n(?= {4}NotificationRecord\()/).slice(1).filter((r) => r.includes(`pkg=${PKG}`) && !/^ {4}NotificationRecord.*\n[^]*?mArchive/.test(r.slice(0, 200)))
  .map((r) => ({ tag: (/ tag=(\S+)/.exec(r) || [])[1], title: (/android\.title=\S+ \(([^\n]*)\)/.exec(r) || [])[1], text: (/android\.text=\S+ \(([^\n]*)\)/.exec(r) || [])[1], raw: r }));
const push = (n, title, body, more = {}) => {
  const url = `./#go?kind=message&org=00000000-0000-4000-8000-000000000001&building=b1&n=${n}`;
  const d = { from: '123456789012', 'google.message_id': `m${n}-${Date.now()}`, tag: `n${n}`, title, body, url, ack: '', urgent: '0', ...more };
  sh(`am broadcast --receiver-foreground -a com.google.android.c2dm.intent.RECEIVE -n ${PKG}/com.google.firebase.iid.FirebaseInstanceIdReceiver ${Object.entries(d).map(([k, v]) => `--es ${q(k)} ${q(v)}`).join(' ')}`);
};
/** What "Turn on" and "sign out" write on the phone. The address itself comes from Google, so this test cannot get one. */
const wants = (on) => sh(`run-as ${PKG} sh -c ${q(`mkdir -p shared_prefs && echo '<map><boolean name="on" value="${on}" /></map>' > shared_prefs/b360push.xml`)}`);
const close = async () => { sh('input keyevent KEYCODE_HOME'); await until('the app process ends', async () => { quiet(`am kill ${PKG}`); return !running(); }); };
const launch = () => sh(`am start -W -n ${PKG}/demo.building360.intelligence.MainActivity`);

const results = [];
let stop = false;
const check = async (name, fn) => {
  if (stop) { results.push({ ok: false, name, error: 'not run' }); return; }
  try { const x = await fn(); results.push({ ok: true, name }); console.log(`PASS ${name}${x ? ` (${x})` : ''}`); }
  catch (e) { stop = !/^tap/.test(name); results.push({ ok: false, name, error: String(e.message).slice(0, 500) }); console.log(`FAIL ${name}: ${e.message}`); shot('failure');
    const texts = [...quiet('cat /sdcard/ui.xml').matchAll(/(?:text|content-desc)="([^"]+)"/g)].map((m) => m[1]);
    console.log(quiet('logcat -d | grep -E "START u0|Displayed|FATAL|ActivityManager.*building360|ActivityTaskManager.*(building360|Force|finish)|WindowManager.*building360|has died" | tail -60')); console.log(`dump: ${dumped}`); console.log(`on the screen: ${JSON.stringify(texts)}`); console.log(quiet('dumpsys window | grep -iE "mCurrentFocus|keyguard|lockscreen" | head -30'));
    if (process.env.CI) { try { console.log(`SHOT ${readFileSync(join(OUT, 'failure.png')).toString('base64')}`); } catch { console.log('no picture'); } }
    writeFileSync(join(OUT, 'failure.txt'), [quiet('logcat -d -t 400'), quiet('dumpsys notification --noredact | head -200'), quiet('cat /sdcard/ui.xml')].join('\n\n=====\n\n')); }
};

(async () => {
  await until('adb root', () => { adb('root'); return true; }, 60000); await wait(3000); adb('wait-for-device'); await until('the phone answers', () => sh('getprop sys.boot_completed') === '1', 60000);
  const api = sh('getprop ro.build.version.sdk');
  await check('the app installs, starts and shows the sign-in screen', async () => {
    adb('install', '-r', '-g', APK); wants(true); launch();
    await until('sign-in screen', () => /text="Sign in/.test(screen()), 90000);
    shot('1-sign-in');
  });
  await check('background: the notification appears while another screen is open', async () => {
    sh('input keyevent KEYCODE_HOME'); await wait(1500);
    if (!running()) throw new Error('the app is not in the background');
    push(1, 'New message', 'Background test');
    const n = await until('notification 1', () => shown().find((x) => x.tag === 'n1'));
    if (n.title !== 'New message') throw new Error(`title ${n.title}`);
  });
  await check('closed: with no process of the app, the notification appears; a repeated delivery shows once', async () => {
    await close();
    push(2, 'New message', 'Closed test');
    await until('notification 2', () => shown().find((x) => x.tag === 'n2'));
    push(2, 'New message', 'Closed test'); await wait(2500);
    const n = shown().filter((x) => x.tag === 'n2').length;
    if (n !== 1) throw new Error(`${n} notifications`);
    quiet('cmd statusbar expand-notifications'); await wait(1500); shot('2-closed-app'); quiet('cmd statusbar collapse');
  });
  await check('locked and asleep: the notification arrives, and the lock screen shows no title and no text of it', async () => {
    sh(`locksettings set-pin ${PIN}`); sh('settings put secure lock_screen_show_notifications 1'); sh('settings put secure lock_screen_allow_private_notifications 0');
    await close();
    sh('input keyevent KEYCODE_SLEEP');
    await until('the phone sleeps', () => /mWakefulness=(Asleep|Dozing)/.test(sh('dumpsys power')));
    quiet('dumpsys battery unplug'); const doze = quiet('dumpsys deviceidle force-idle');
    if (running()) throw new Error('the app still runs');
    push(3, 'Secret title 4711', 'Secret text 4711');
    const n = await until('notification 3', () => shown().find((x) => x.tag === 'n3'));
    if (!/vis=PRIVATE/.test(n.raw)) throw new Error('not marked as private');
    quiet('dumpsys deviceidle unforce'); quiet('dumpsys battery reset');
    sh('input keyevent KEYCODE_WAKEUP'); await wait(2500);
    if (!/(isKeyguardShowing|mShowingLockscreen|mKeyguardShowing|showing)=true/.test(quiet('dumpsys window'))) throw new Error('the phone is not locked');
    const s = await until('the lock screen shows a notification of the app', () => { const x = screen(); return /text="Building360 Staging"/.test(x) && x; }, 20000);
    shot('3-lock-screen');
    if (/4711|Closed test|Background test/.test(s)) throw new Error('private text on the lock screen');
    // Somebody who holds the locked phone opens the notification wider: still nothing private.
    const e = /content-desc="Expand"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(s);
    if (e) { sh(`input tap ${Math.trunc((+e[1] + +e[3]) / 2)} ${Math.trunc((+e[2] + +e[4]) / 2)}`); await wait(2000); }
    const wide = screen(); shot('3-lock-screen-wide');
    console.log(`the locked phone shows: ${JSON.stringify([...wide.matchAll(/ text="([^"]+)"/g)].map((m) => m[1]))}`);
    if (/4711|Closed test|Background test/.test(wide)) throw new Error('private text on the lock screen after opening it wider');
    return doze.split('\n')[0];
  });
  await check('tap: after unlocking, the app opens and says that the notification waits for the sign-in', async () => {
    sh('wm dismiss-keyguard'); await wait(1500); sh(`input text ${PIN}`); sh('input keyevent KEYCODE_ENTER'); await wait(2500);
    sh('cmd statusbar expand-notifications');
    // Android itself puts three notifications of one app in a group. A tap on a folded group goes to the group, so unfold it first, as a person does.
    const list = await until('the group of the app', () => { const x = screen(); return x.includes('text="Building360 Staging"') && x; });
    const fold = /content-desc="(Expand|Collapse)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(list.slice(list.indexOf('text="Building360 Staging"')));
    console.log(`the group: ${fold ? fold[0] : 'no fold button'}`);
    if (fold && fold[1] === 'Expand') { sh(`input tap ${Math.trunc((+fold[2] + +fold[4]) / 2)} ${Math.trunc((+fold[3] + +fold[5]) / 2)}`); await wait(2500); }
    const at = await until('the notification in the list', () => { const m = /text="Secret title 4711"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(screen()); return m && m.slice(1).map(Number); });
    shot('4-unlocked-list');
    console.log(`the list shows: ${JSON.stringify([...sh('cat /sdcard/ui.xml').matchAll(/ text="([^"]+)"/g)].map((m) => m[1]))}; groups: ${sh('dumpsys notification --noredact').match(/ groupKey=\S+/g) || ''}`);
    quiet('logcat -c');
    sh(`input tap ${Math.trunc((at[0] + at[2]) / 2)} ${Math.trunc((at[1] + at[3]) / 2)}`);
    await until('the text about the waiting notification', () => /Sign in to open the notification/.test(screen()), 60000);
    shot('5-after-tap');
    if (shown().some((x) => x.tag === 'n3')) throw new Error('the tapped notification is still there');
  });
  // Android 14 closes every open app that shows a web view when Google Play services restarts itself: also an app with only an empty web view,
  // never one without (measured). No app can prevent that. Only this exact line of the system allows one more start, and the output says so.
  const byPlay = () => quiet(`logcat -d | grep "Killing.*${PKG}" | grep "provider com.google.android.gms" | tail -1`);
  const openLink = async () => {
    const out = sh(`am start -W -n ${PKG}/demo.building360.intelligence.MainActivity --es b360.link ${q('./#go?kind=vote&org=00000000-0000-4000-8000-000000000001&building=b1&n=5')}`);
    try { await until('the text about the waiting notification', () => /Sign in to open the notification/.test(screen()), 30000); return out; }
    catch (e) { throw new Error(`${e.message}; am said: ${out.replace(/\s+/g, ' ')}; running: ${running()}`); }
  };
  await check('a link reaches the app also when Android starts it from nothing, five times', async () => {
    const took = []; let closed = 0;
    for (let i = 1; i <= 5; i++) {
      await close(); quiet('logcat -c');
      const t = Date.now();
      try { await openLink(); }
      catch (e) { if (!byPlay() || closed++) throw new Error(`start ${i} of 5: ${e.message}`); console.log(`NOTE start ${i} of 5 repeated, the system closed the app: ${byPlay()}`); i--; continue; }
      took.push(Date.now() - t);
    }
    return `${took.join(', ')} ms; closed by a restart of Play services: ${closed}`;
  });
  await check('Google Play services restarts while the app is open: a link opens the app again', async () => {
    quiet('logcat -c'); const pid = quiet(`pidof ${PKG}`);
    sh('am force-stop com.google.android.gms'); await wait(4000);
    const ended = quiet(`pidof ${PKG}`) !== pid;
    if (ended && !byPlay()) throw new Error('the app ended for another reason');
    await openLink();
    return ended ? 'the system had closed the app' : 'the app had stayed open';
  });
  await check('signed out: a late message shows nothing', async () => {
    await close(); wants(false); sh('cmd notification cancel_all 2>/dev/null; true');
    const before = shown().map((x) => x.tag);
    push(9, 'New message', 'Late'); await wait(5000);
    if (shown().some((x) => x.tag === 'n9')) throw new Error('shown after the sign-out');
    return `others still listed: ${before.join(', ') || 'none'}`;
  });
  writeFileSync(join(OUT, 'evidence.json'), `${JSON.stringify({ at: new Date().toISOString(), device: `Android emulator, API ${api}, ${sh('getprop ro.product.model')}`, note: 'Google to phone transport is not part of this test: no Firebase project.', results }, null, 2)}\n`);
  const bad = results.filter((r) => !r.ok).length;
  console.log(`${results.length - bad}/${results.length} passed on API ${api}`);
  process.exitCode = bad ? 1 : 0; // no process.exit: the log must be written to its end
})();
