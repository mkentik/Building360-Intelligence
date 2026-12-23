// Smoke test of the PACKAGED desktop app (not the dev build): launches the unpacked binary through
// Playwright's Electron driver, checks the security settings and a real journey, takes a screenshot.
// Run: xvfb-run -a env NODE_PATH=$(npm root -g) node smoke-test.cjs release/linux-unpacked/building360-demo
const { _electron } = require('playwright');
const path = require('path');
(async () => {
  const exe = path.resolve(process.argv[2]);
  const app = await _electron.launch({ executablePath: exe, args: ['--no-sandbox'] });
  const results = [];
  const check = (n, ok, d = '') => results.push({ n, ok: Boolean(ok), d });
  const page = await app.firstWindow();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.waitForSelector('h1', { timeout: 30000 });
  check('loads app://b360', page.url().startsWith('app://b360/'), page.url());
  const csp = await page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '');
  check('content security policy present', csp.includes("script-src 'self'"), csp.slice(0, 60));
  check('no node in renderer', await page.evaluate(() => typeof require === 'undefined' && typeof process === 'undefined'));
  const prefs = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const p = w.webContents.getLastWebPreferences(); return { ci: p.contextIsolation, ni: p.nodeIntegration, sb: p.sandbox }; });
  check('contextIsolation+sandbox, no nodeIntegration', prefs.ci === true && prefs.ni === false && prefs.sb === true, JSON.stringify(prefs));
  const blocked = await page.evaluate(async () => { try { await fetch('https://example.org/'); return false; } catch { return true; } });
  check('outbound network blocked', blocked);
  const before = await page.evaluate(() => window.open('https://example.org') === null);
  check('new windows denied', before && app.windows().length === 1);
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  check('signed-out first: sign-in screen, no navigation', (await page.getByRole('navigation', { name: 'Main navigation' }).count()) === 0 && (await page.getByRole('heading', { name: 'Sign in' }).count()) === 1);
  await page.getByRole('button', { name: /: treas \(/ }).click();
  await page.locator('form button[type=submit]').click();
  await page.locator('.account').waitFor();
  check('signs in as treasurer with the demo code', /Signed in as treas/.test(await page.locator('.account').innerText()));
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Bills', exact: true }).click();
  await page.getByRole('button', { name: 'Payments and receipts' }).click();
  await page.getByLabel('Unit').selectOption('U2');
  await page.getByLabel('Amount (EUR)').fill('5');
  await page.getByLabel('Reference or note').fill('Desktop smoke');
  await page.getByRole('button', { name: 'Record payment' }).click();
  check('records a payment', await page.getByText('Payment recorded', { exact: true }).isVisible());
  await page.reload();
  await page.waitForSelector('h1');
  const kept = await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('b360-rc1-')));
  check('local demo data persists', kept);
  const enc = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('b360-rc1-') && k !== 'b360-rc1-workspace').map((k) => localStorage.getItem(k).startsWith('b360enc1:')));
  check('saved data is encrypted', enc.length > 0 && enc.every(Boolean), JSON.stringify(enc));
  const hdr = await page.evaluate(async () => { const r = await fetch('app://b360/index.html'); return r.headers.get('x-content-type-options'); });
  check('security headers on bundled files', hdr === 'nosniff', String(hdr));
  const unexpected = errors.filter((e) => !e.includes('example.org')); // the two deliberate blocked calls above log errors
  check('no unexpected console errors', unexpected.length === 0, unexpected.join(' | ').slice(0, 300));
  await page.screenshot({ path: path.join(__dirname, '..', '..', 'docs', 'screenshots', 'rc2', 'desktop-app-linux.png') });
  await app.close();
  for (const r of results) console.log(r.ok ? 'PASS' : 'FAIL', r.n, r.d);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
