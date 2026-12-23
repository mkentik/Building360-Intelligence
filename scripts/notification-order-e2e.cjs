#!/usr/bin/env node
/*
 * Real Chromium, no network and no accounts: 60 pushes while the page asks the worker without a pause to tidy the list.
 * Every notification must still be in the list afterwards. `--old` reads the list directly, the way it was before: it shows the loss.
 */
const { chromium } = require('playwright'); const http = require('node:http'); const { readFileSync, mkdtempSync } = require('node:fs'); const { join } = require('node:path'); const { tmpdir } = require('node:os');
const OLD = process.argv.includes('--old'), N = 60;
const sw = `${readFileSync(join(__dirname, '../apps/web/src/push-sw.js'), 'utf8')}\nself.addEventListener("install",()=>self.skipWaiting());self.addEventListener("activate",(e)=>e.waitUntil(self.clients.claim()));`;
(async () => {
  const srv = http.createServer((q, r) => { r.setHeader('Content-Type', q.url === '/sw.js' ? 'text/javascript' : 'text/html'); r.end(q.url === '/sw.js' ? sw : '<!doctype html><title>test</title>'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const origin = `http://localhost:${srv.address().port}`;
  const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'b360-order-')), { channel: 'chromium', headless: true, permissions: ['notifications'] });
  let lost = 0;
  try {
    const p = ctx.pages()[0]; await p.goto(origin);
    const s = await ctx.newCDPSession(p); let id;
    s.on('ServiceWorker.workerRegistrationUpdated', (e) => { id = e.registrations[0]?.registrationId || id; });
    await s.send('ServiceWorker.enable');
    await p.evaluate(async () => { await navigator.serviceWorker.register('sw.js'); await navigator.serviceWorker.ready; });
    await p.waitForTimeout(800);
    for (let i = 0; i < N; i++) {
      await p.evaluate((old) => { window.stop = false; (async () => {
        const r = await navigator.serviceWorker.ready, all = [...Array(99).keys()];
        while (!window.stop) { if (old) await r.getNotifications(); else await new Promise((d) => { const m = new MessageChannel(); m.port1.onmessage = d; r.active.postMessage({ b360tidy: all }, [m.port2]); }); }
      })(); }, OLD);
      await s.send('ServiceWorker.deliverPushMessage', { origin, registrationId: id, data: JSON.stringify({ title: 't', tag: `n${i}` }) });
      await p.waitForTimeout(150);
      if (!await p.evaluate(async (t) => { window.stop = true; await new Promise((r) => setTimeout(r, 60)); return (await (await navigator.serviceWorker.ready).getNotifications()).some((n) => n.tag === t); }, `n${i}`)) lost++;
    }
  } finally { await ctx.close(); srv.close(); }
  console.log(`${lost ? 'FAIL' : 'PASS'} ${N - lost} of ${N} notifications are still in the list${OLD ? ' (old way)' : ''}`);
  process.exitCode = lost ? 1 : 0;
})();
