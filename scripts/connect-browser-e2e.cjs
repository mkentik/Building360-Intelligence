// Building360 Connect in real browsers against the STAGING server: two accounts, two separate browser profiles ("devices").
// Needs a staging build served on :4173 (or at B360_E2E_URL, for example a sub-folder or the published staging address) and the settings B360_LIVE_ORG, B360_LIVE_USERS, B360_LIVE_STATE, B360_CONNECT_BUILDING.
// Synthetic accounts and text only. `--push` adds the real push test: the receiver's app is closed, then its browser is restarted.
const { chromium } = require('playwright');
const { createHmac } = require('node:crypto');
const { mkdtempSync, readFileSync, writeFileSync, mkdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const env = process.env, URL_ = env.B360_E2E_URL || 'http://localhost:4173/', PUSH = process.argv.includes('--push');
const users = JSON.parse(readFileSync(env.B360_LIVE_USERS, 'utf8')), secrets = JSON.parse(readFileSync(env.B360_LIVE_STATE, 'utf8'));
const ORG = env.B360_LIVE_ORG, B = env.B360_CONNECT_BUILDING, SHOTS = 'docs/screenshots/connect';
mkdirSync(SHOTS, { recursive: true });
const totp = (s) => {
  let bits = ''; for (const c of s.replace(/=+$/, '')) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from((bits.match(/.{8}/g) || []).map((x) => parseInt(x, 2)));
  const t = Buffer.alloc(8); t.writeBigUInt64BE(BigInt(Math.trunc(Date.now() / 30000)));
  const h = createHmac('sha1', key).update(t).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, '0');
};
const results = [], devices = [];
const check = async (name, fn) => { if (stop) { results.push([false, `not run: ${name}`]); return; } const t = Date.now(); try { const extra = await fn(); results.push([true, name]); console.log(`PASS ${name}${extra ? ` (${extra})` : ''} [${Date.now() - t} ms]`); } catch (e) { results.push([false, name]); stop = true; for (const d of devices) if (d.page.problems.length) console.log('  problems:', d.page.problems.join(' ; ').slice(0, 600)); for (const d of devices) await d.page.screenshot({ path: join(tmpdir(), `b360-fail-${devices.indexOf(d)}.png`) }).catch(() => undefined); console.log(`FAIL ${name}: ${String(e.message).split('\n').slice(0, 4).join(' | ')}`); } };
let stop = false;
const T = { timeout: 15000 };
const device = async (viewport, dir = mkdtempSync(join(tmpdir(), 'b360-device-')), extra = {}) => {
  const ctx = await chromium.launchPersistentContext(dir, { channel: 'chromium', headless: true, viewport, locale: 'en-GB', permissions: ['notifications'],
    // Google's push connection on its second port, 443. Test containers often close the first one, 5228.
    ...(PUSH ? { args: ['--gcm-mcs-endpoint=https://mtalk.google.com:443'] } : {}), ...(env.HTTPS_PROXY ? { proxy: { server: env.HTTPS_PROXY, bypass: 'localhost' } } : {}), ...extra });
  const page = ctx.pages()[0] || await ctx.newPage(); page.setDefaultTimeout(15000);
  page.problems = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_INTERNET_DISCONNECTED|WebSocket connection/.test(m.text())) page.problems.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => page.problems.push((e.stack || e.message).slice(0, 400)));
  // platform_list_orgs: the server refuses it to everybody who is not a platform operator. The app asks once at sign-in.
  page.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('/rpc/platform_list_orgs')) page.problems.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  const d = { ctx, page, dir }; devices.push(d); return d;
};
const signIn = async (page, who, url) => {
  if (url) await page.goto(url);
  await page.getByLabel(/^Email/).fill(users[who].email);
  await page.getByLabel(/^Password/).fill(users[who].password);
  await page.getByLabel(/authenticator|code/i).last().fill(totp(secrets[who].secret));
  await page.getByRole('button', { name: /^sign in/i }).click();
  await page.getByText(/New messages arrive at once/).waitFor({ timeout: 40000 });
};
const link = (q) => `${URL_}#go?${new URLSearchParams({ org: ORG, building: B, ...q })}`;
const box = (p) => p.getByRole('textbox', { name: 'Message', exact: true });
const send = async (p, text) => { await box(p).fill(text); await p.getByRole('button', { name: 'Send', exact: true }).click(); };
const bubble = (p, text) => p.locator('.cn-thread .msg', { hasText: text });

(async () => {
  const run = Date.now().toString(36), a = await device({ width: 1280, height: 860 }), b = await device({ width: 390, height: 844 });
  try {
    await check('two accounts sign in on two devices; a link from a notification opens the right building', async () => {
      await signIn(a.page, 'manager', link({ kind: 'message', thread: '' }));
      await signIn(b.page, 'owner1', link({ kind: 'message', thread: '' }));
    });
    await check('the manager opens a private conversation from the list of people', async () => {
      await a.page.getByRole('button', { name: /^Conversations/ }).click();
      await a.page.getByRole('button', { name: 'New conversation' }).click();
      await a.page.getByRole('radio', { name: /Owner U1/ }).first().check();
      await a.page.getByRole('button', { name: 'Open', exact: true }).click();
      await box(a.page).waitFor(T);
      await b.page.getByRole('button', { name: /^Conversations/ }).click();
    });
    await check('a message arrives on the other device without a reload', async () => {
      await send(a.page, `Hello ${run}`);
      const t = Date.now();
      await b.page.locator('.split-list button', { hasText: `Hello ${run}` }).waitFor(T);
      return `about ${Date.now() - t} ms after the click`;
    });
    await check('the unread counter shows, and the sender sees Delivered, then Read', async () => {
      await b.page.locator('.split-list button', { hasText: `Hello ${run}` }).locator('.cn-count').waitFor(T);
      await bubble(a.page, `Hello ${run}`).getByText('Delivered').waitFor({ timeout: 25000 }); // at once, or after the 15 s check when the live hint got lost
      await b.page.locator('.split-list button', { hasText: `Hello ${run}` }).click();
      await bubble(a.page, `Hello ${run}`).getByText('Read', { exact: true }).waitFor(T);
      await b.page.locator('.split-list button', { hasText: `Hello ${run}` }).locator('.cn-count').waitFor({ state: 'detached', timeout: 15000 });
    });
    await check('offline: two messages wait on the device and arrive once, in order, when the network is back', async () => {
      await b.ctx.setOffline(true);
      await send(b.page, `Offline one ${run}`); await send(b.page, `Offline two ${run}`);
      await bubble(b.page, `Offline two ${run}`).getByText('Waiting for the connection').waitFor(T);
      await b.page.getByText(/No connection. You can write/).waitFor(T);
      await b.page.screenshot({ path: join(SHOTS, 'offline-phone-390.png') });
      if (await b.page.evaluate((r) => JSON.stringify({ ...localStorage }).includes(r), run)) throw new Error('readable text in the storage of the device');
      await b.ctx.setOffline(false);
      await bubble(a.page, `Offline two ${run}`).waitFor({ timeout: 40000 });
      const texts = await a.page.locator('.cn-thread .msg p').allInnerTexts();
      const mine = texts.filter((x) => x.includes(run) && x.includes('Offline'));
      if (JSON.stringify(mine) !== JSON.stringify([`Offline one ${run}`, `Offline two ${run}`])) throw new Error(`order or duplicates: ${mine}`);
    });
    await check('offline, app closed, app opened again: the message is still sent', async () => {
      await box(b.page).waitFor(T);
      await b.ctx.setOffline(true); await send(b.page, `Closed app ${run}`);
      await bubble(b.page, `Closed app ${run}`).getByText('Waiting for the connection').waitFor(T);
      await b.page.waitForTimeout(500);
      await b.page.close(); await b.ctx.setOffline(false);
      b.page = await b.ctx.newPage(); b.page.problems = [];
      if (await bubble(a.page, `Closed app ${run}`).count()) throw new Error('sent before the sign-in');
      await signIn(b.page, 'owner1', link({ kind: 'message', thread: '' }));
      await bubble(a.page, `Closed app ${run}`).waitFor(T);
    });
    await check('a PDF goes to the other account and opens with the same content', async () => {
      const body = Buffer.from(['%PDF-1.4', `% ${run}`, '1 0 obj', '<< /Type /Catalog /Pages 2 0 R >>', 'endobj', '2 0 obj', '<< /Type /Pages /Kids [] /Count 0 >>', 'endobj', 'trailer << /Root 1 0 R >>', 'startxref', '0', '%%EOF', ''].join('\n'));
      await a.page.locator('input[type=file]').setInputFiles({ name: `plan-${run}.pdf`, mimeType: 'application/pdf', buffer: body });
      await a.page.getByText(`plan-${run}.pdf (`).waitFor(T);
      await send(a.page, `With a file ${run}`);
      await b.page.getByRole('button', { name: /^Conversations/ }).click();
      await b.page.locator('.split-list button', { hasText: `With a file ${run}` }).click();
      const [d] = await Promise.all([b.page.waitForEvent('download', T), b.page.getByRole('button', { name: new RegExp(`Open plan-${run}.pdf`) }).click()]);
      if (!readFileSync(await d.path()).equals(body)) throw new Error('other content');
    });
    await check('a photo loses its hidden data (place, camera) before it leaves the device; a harmful PDF does not leave it', async () => {
      const seg = (m, b) => Buffer.concat([Buffer.from([0xff, m, (b.length + 2) >> 8, (b.length + 2) & 255]), b]);
      const pic = Buffer.from(await a.page.evaluate(async () => { const c = document.createElement('canvas'); c.width = c.height = 8; const g = c.getContext('2d'); g.fillStyle = '#28a'; g.fillRect(0, 0, 8, 8); const x = await new Promise((r) => c.toBlob(r, 'image/jpeg')); return [...new Uint8Array(await x.arrayBuffer())]; }));
      const photo = Buffer.concat([pic.subarray(0, 2), seg(0xe1, Buffer.from('Exif\0\0MM\0*synthetic GPS 37.97 23.72', 'latin1')), pic.subarray(2), Buffer.from('ftypmp42 video of a motion photo')]);
      // The browser does not show the body of a file upload to the test, so the page itself keeps a copy of what it sends.
      await a.page.evaluate(() => { const real = window.fetch; window.b360sent = []; window.fetch = async (u, o) => { if (String(u).includes('/storage/v1/object/') && o && o.method === 'POST') window.b360sent.push([...new Uint8Array(await new Response(o.body).arrayBuffer())]); return real(u, o); }; });
      const sent = async () => (await a.page.evaluate(() => window.b360sent.splice(0))).map((x) => Buffer.from(x));
      await a.page.locator('input[type=file]').setInputFiles({ name: `photo-${run}.jpg`, mimeType: 'image/jpeg', buffer: photo });
      await a.page.getByText(`photo-${run}.jpg (`).waitFor(T);
      const up = await sent();
      if (up.length !== 1 || up[0][0] !== 0xff || up[0][1] !== 0xd8) throw new Error(`the test saw ${up.length} uploads, or not a JPEG`);
      if (/GPS|ftypmp42/.test(up[0].toString('latin1'))) throw new Error('hidden data was uploaded');
      await a.page.locator('input[type=file]').setInputFiles({ name: 'harmful.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /OpenAction << /S /JavaScript /JS (x) >> >>\nendobj\nstartxref\n0\n%%EOF\n') });
      await a.page.getByText(/The safety check refused this file/).waitFor(T);
      if ((await sent()).length) throw new Error('the harmful file was uploaded');
      await send(a.page, `With a photo ${run}`);
      await b.page.getByRole('button', { name: new RegExp(`photo-${run}.jpg`) }).click();
      await b.page.locator('.cn-img').first().waitFor(T);
      if (!(await b.page.locator('.cn-img').first().evaluate((i) => i.decode().then(() => i.naturalWidth === 8)))) throw new Error('the picture does not open');
    });
    await check('a resident declares a payment; the management gets a notification and refuses it with a reason; the resident reads the reason', async () => {
      const cents = String(Date.now() % 90 + 10), amount = `${Date.now() % 700 + 100},${cents}`;
      await b.page.locator('.subnav').first().getByRole('button', { name: /^Units/ }).click();
      const f = b.page.getByRole('region', { name: 'Declare a payment' });
      await f.getByLabel('Amount (EUR)').fill(amount); await f.getByLabel(/^Transfer reference/).fill(`synthetic ${run}`);
      await f.getByRole('button', { name: 'Send declaration' }).click();
      await f.getByText('The declaration was sent.').waitFor(T);
      await b.page.screenshot({ path: join(SHOTS, 'declare-payment-phone-390.png'), fullPage: true });
      const row = a.page.locator('li.msg', { hasText: `synthetic ${run}` });
      for (let i = 0; i < 5 && !(await row.count()); i += 1) { // the newest approval is on top; until it arrives an older one can be there
        await a.page.locator('.nav button', { hasText: 'Messages' }).click();
        await a.page.locator('.subnav').first().getByRole('button', { name: /^Notifications/ }).click();
        await a.page.getByRole('button', { name: /^Open: Something waits for your approval/ }).first().click();
        await row.waitFor({ timeout: 4000 }).catch(() => undefined);
      }
      await row.getByLabel('Reason for the refusal').fill(`Not found ${run}`);
      await a.page.screenshot({ path: join(SHOTS, 'residents-desktop.png'), mask: [a.page.locator('.account'), a.page.getByRole('region', { name: 'Invitations' }).locator('ul')], maskColor: '#ffffff' });
      await row.getByRole('button', { name: 'Refuse' }).click();
      await f.getByText(`Not found ${run}`).waitFor(T); // no reload on the other device
      await a.page.locator('.nav button', { hasText: 'Messages' }).click();
      await a.page.locator('.subnav').first().getByRole('button', { name: /^Conversations/ }).click();
      await a.page.locator('.split-list button', { hasText: `With a photo ${run}` }).click();
    });
    await check('search finds the message; mute and unmute work', async () => {
      await b.page.locator('.subnav').first().getByRole('button', { name: /^Conversations/ }).click();
      await b.page.getByRole('searchbox').fill(`file ${run}`); await b.page.getByRole('button', { name: 'Search', exact: true }).click();
      await b.page.getByText('1 results').waitFor(T);
      await b.page.getByRole('button', { name: 'Close', exact: true }).click();
      await b.page.getByRole('button', { name: 'Mute for 8 hours' }).click();
      await b.page.getByRole('button', { name: 'Unmute' }).click();
      await b.page.getByRole('button', { name: 'Mute for 8 hours' }).waitFor(T);
    });
    await check('phone 320: no sideways scrolling in all four screens; Greek and the dark theme work', async () => {
      await b.page.setViewportSize({ width: 320, height: 640 });
      for (const n of [/^Conversations/, /^Units/, /^Notifications/, /^Notification settings/]) {
        await b.page.locator('.subnav').first().getByRole('button', { name: n }).first().click();
        const over = await b.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (over > 0) throw new Error(`${n}: ${over}px too wide`);
      }
      await b.page.setViewportSize({ width: 390, height: 844 });
      await b.page.screenshot({ path: join(SHOTS, 'settings-phone-390.png'), fullPage: true });
      await a.page.screenshot({ path: join(SHOTS, 'conversation-desktop.png') });
      await a.page.getByRole('button', { name: 'EL', exact: true }).click(); await a.page.locator('.topbar select').last().selectOption('dark');
      await a.page.getByRole('heading', { name: 'Building360 Connect' }).waitFor(T); await a.page.getByRole('button', { name: 'Νέα συνομιλία' }).waitFor(T);
      await a.page.screenshot({ path: join(SHOTS, 'conversation-desktop-dark-el.png'), mask: [a.page.locator('.account')], maskColor: '#111b2b' });
      await a.page.getByRole('button', { name: 'EN', exact: true }).click(); await a.page.locator('.topbar select').last().selectOption('light');
    });
    if (PUSH) await pushTests(a, b, run);
    await check('no console errors and no CSP violations', async () => { const all = [...a.page.problems, ...b.page.problems]; if (all.length) throw new Error(all.join(' ; ')); });
  } finally { await a.ctx.close().catch(() => undefined); await b.ctx.close().catch(() => undefined); }
  const bad = results.filter((r) => !r[0]).length;
  console.log(`${results.length - bad}/${results.length} passed`);
  writeFileSync(join(SHOTS, PUSH ? 'evidence-push.json' : 'evidence.json'), `${JSON.stringify({ at: new Date().toISOString(), browser: 'Chromium (Playwright), two profiles, no physical phones', server: 'staging', results: results.map(([ok, name]) => ({ ok, name })) }, null, 1)}\n`);
  process.exit(bad ? 1 : 0);
})();

async function pushTests(a, b, run) {
  const worker = async (ctx) => { const w = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', T); return w; };
  // Through the worker's own line: a plain read during a push takes the notification out of Chromium's list (scripts/notification-order-e2e.cjs).
  /* global inOrder */
  const shown = async (ctx) => (await worker(ctx)).evaluate(async () => (await inOrder(() => self.registration.getNotifications())).map((n) => ({ title: n.title, body: n.body, tag: n.tag, url: n.data && n.data.url })));
  const until = async (fn, ms) => { const end = Date.now() + ms; for (;;) { const r = await fn(); if (r) return r; if (Date.now() > end) throw new Error('timeout'); await new Promise((x) => setTimeout(x, 500)); } };
  await check('push: this device subscribes at the real push service of the browser', async () => {
    await b.page.locator('.subnav').first().getByRole('button', { name: 'Notification settings' }).click();
    await b.page.getByRole('button', { name: 'Turn on', exact: true }).click();
    await b.page.getByText(/^On\. They also arrive/).waitFor({ timeout: 60000 });
  });
  await check('push: notifications turn off and on again', async () => {
    // A brand new browser profile registers itself at Google a second time in its first seconds. An address made before that is dead.
    await b.page.waitForTimeout(12000);
    await b.page.getByRole('button', { name: 'Turn off on this device' }).click();
    await b.page.getByRole('button', { name: 'Turn on', exact: true }).click();
    await b.page.getByText(/^On\. They also arrive/).waitFor({ timeout: 60000 });
    await b.page.waitForTimeout(3000);
  });
  await check('push: with the app closed (no window), the notification arrives with private text', async () => {
    await b.page.close();
    if (b.ctx.pages().length) throw new Error('a window is still open');
    await send(a.page, `Secret text ${run}`);
    const n = await until(async () => (await shown(b.ctx)).at(-1), 60000);
    if (JSON.stringify(n).includes('Secret text')) throw new Error('the text is on the lock screen');
    if (!n.url.startsWith('./#go?kind=message')) throw new Error(`link ${n.url}`);
    b.link = n.url;
    return `"${n.title}: ${n.body}"`;
  });
  await check('push: a tap opens the app; after the sign-in the conversation is open and the notification is gone', async () => {
    b.page = await b.ctx.newPage(); b.page.problems = [];
    await signIn(b.page, 'owner1', new URL(b.link, URL_).href);
    await bubble(b.page, `Secret text ${run}`).waitFor(T);
    await until(async () => (await shown(b.ctx)).length === 0, 15000);
  });
  await check('push: the whole browser of the receiver is off; the notification arrives after it starts again', async () => {
    await b.ctx.close();
    await send(a.page, `While switched off ${run}`);
    await new Promise((x) => setTimeout(x, 4000));
    Object.assign(b, await device({ width: 390, height: 844 }, b.dir));
    await until(async () => (await shown(b.ctx)).length > 0, 90000);
  });
  await check('push: signing out turns it off on this device; a later message shows nothing', async () => {
    b.page = b.ctx.pages()[0] || await b.ctx.newPage(); b.page.setDefaultTimeout(15000); b.page.problems = [];
    await signIn(b.page, 'owner1', link({ kind: 'message', thread: '' }));
    const sub = () => b.page.evaluate(async () => Boolean(await (await navigator.serviceWorker.ready).pushManager.getSubscription()));
    if (!(await sub())) throw new Error('no subscription before the sign-out');
    await b.page.getByRole('button', { name: 'Sign out' }).click();
    await until(async () => !(await sub()), 15000);
    await until(async () => (await shown(b.ctx)).length === 0, 15000);
    await send(a.page, `After the sign-out ${run}`);
    await new Promise((x) => setTimeout(x, 12000));
    const n = await shown(b.ctx);
    if (n.length) throw new Error(`${n.length} notifications after the sign-out`);
  });
}
