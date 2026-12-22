// Temporary: repeats the sequence of the one failed cold start and prints Android's own log when it happens again.
const { execFileSync } = require('node:child_process');
const P = 'com.mkentik.building360.staging', C = `${P}/demo.building360.intelligence.MainActivity`;
const sh = (c) => { try { return execFileSync('adb', ['shell', c], { encoding: 'utf8', timeout: 40000, maxBuffer: 64e6 }).trim(); } catch (e) { return `ERR ${e.message}`; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const top = () => sh('dumpsys activity activities | grep -m1 topResumedActivity');
const link = "'./#go?kind=vote&org=00000000-0000-4000-8000-000000000001&building=b1&n=5'";
(async () => {
  const end = Date.now() + 15 * 60000; let n = 0, bad = 0; const tries = {};
  while (Date.now() < end && n < 110 && bad < 3) {
    n++; sh('logcat -c');
    sh(`am start -W -f 0x30000000 -a b360.open.n${n} -n ${C} --es b360.link ${link}`); await wait(2000);
    sh('input keyevent KEYCODE_HOME'); let k = 0;
    for (;;) { k++; sh(`am kill ${P}`); if (!/^\d/.test(sh(`pidof ${P}`)) || k > 40) break; await wait(700); }
    tries[k] = (tries[k] || 0) + 1;
    const said = sh(`am start -W -n ${C} --es b360.link ${link}`); await wait(3000);
    const t = top();
    if (!t.includes(P)) { bad++; console.log(`-- cycle ${n}, kill tries ${k}: in front: ${t}\nam said: ${said.replace(/\s+/g, ' ')}\npid: ${sh(`pidof ${P}`)}\n${sh('logcat -d -v time | grep -E "ActivityManager|ActivityTaskManager|WindowManager|AndroidRuntime|Zygote|lowmemorykiller|building360|DEBUG|am_|wm_" | tail -70')}\n--`); await wait(20000); console.log(`20 s later: ${top()}`); }
  }
  console.log(`PROBE: ${bad} of ${n} starts did not reach the screen; kill tries ${JSON.stringify(tries)}`);
})();
