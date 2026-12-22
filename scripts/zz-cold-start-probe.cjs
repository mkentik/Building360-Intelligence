// Temporary: finds out when Android drops an activity that is started right after its process ended.
const { execFileSync } = require('node:child_process');
const P = 'com.mkentik.building360.staging', C = `${P}/demo.building360.intelligence.MainActivity`;
const sh = (c) => { try { return execFileSync('adb', ['shell', c], { encoding: 'utf8', timeout: 40000 }); } catch (e) { return `ERR ${e.message}`; } };
const top = () => (/topResumedActivity=.*? (\S+\/\S+)/.exec(sh('dumpsys activity activities | grep -m1 topResumedActivity')) || [])[1] || '?';
const modes = {
  // home, end the process as soon as Android allows it, start at once: all inside the phone, so without the delay of adb
  tight: `input keyevent HOME; while pidof ${P} >/dev/null; do am kill ${P}; done; am start -n ${C} >/dev/null`,
  // the same, but the activity has reported "stopped" (its state is saved) before the process ends
  saved: `input keyevent HOME; i=0; until dumpsys activity activities | grep -A40 "ActivityRecord.*${P}" | grep -q "mHaveState=true"; do i=$((i+1)); [ $i -gt 40 ] && break; sleep 0.2; done; while pidof ${P} >/dev/null; do am kill ${P}; done; am start -n ${C} >/dev/null`,
};
sh(`am start -W -n ${C}`);
for (const m of Object.keys(modes)) { let bad = 0; const N = 14;
  for (let i = 0; i < N; i++) {
    sh('sleep 1; logcat -c'); const out = sh(modes[m]); sh('sleep 3.5'); const t = top();
    if (!t.includes(P)) { bad++; if (bad <= 2) console.log(`-- ${m} ${i}: in front ${t} ${out.trim().slice(0, 150)}\n${sh(`logcat -d -v time | grep -E "ActivityManager|ActivityTaskManager|am_|wm_" | grep -E "${P}|Force|saved state" | tail -14`)}`); sh(`am start -W -n ${C}`); }
  }
  console.log(`PROBE ${m}: ${bad} of ${N} starts did not reach the screen`); }
