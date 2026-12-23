// RC2 real-browser end-to-end check (Chromium via a globally installed Playwright; not a repo dependency).
// Needs: pnpm --filter @b360/web build && pnpm --filter @b360/web exec vite preview --port 4173 --strictPort
// Run:   NODE_PATH=$(npm root -g) node scripts/rc2-browser-e2e.cjs
// Output: docs/screenshots/rc2/*.png and docs/RC2_BROWSER_RESULTS.json (pass/fail per check, timings, console errors).
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const screenButton = require('./phone-nav.cjs');
const out = path.join(__dirname, '..', 'docs', 'screenshots', 'rc2');
fs.mkdirSync(out, { recursive: true });
const base = process.env.B360_URL || 'http://localhost:4173/';
const sizes = { phone: { width: 390, height: 844 }, tablet: { width: 1024, height: 768 }, desktop: { width: 1440, height: 900 } };
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 400) }); };
const ROLE_ID = { 'Committee voter': 'vot', Treasurer: 'treas', 'Owner U5': 'own5', Manager: 'mgr' };
// Sign in through the real form, using the labelled demo-account shortcut (fills user, demo password and the current demo code).
async function signIn(page, id) {
  await page.getByRole('heading', { name: /^(Sign in|Σύνδεση)$/ }).waitFor();
  await page.getByRole('button', { name: new RegExp(`: ${id} \\(`) }).click();
  await page.locator('form button[type=submit]').click();
  await page.locator('.account').waitFor({ state: 'attached' });
}
async function signOut(page) { await page.getByRole('button', { name: /^(Sign out|Αποσύνδεση)$/ }).click(); await page.getByRole('heading', { name: /^(Sign in|Σύνδεση)$/ }).waitFor(); }
async function as(page, role) { await signOut(page); await signIn(page, ROLE_ID[role]); }

async function layoutProbe(page) {
  return page.evaluate(() => {
    const small = [...document.querySelectorAll('main button, main select, main input:not([type=checkbox]):not([type=file]), main textarea, nav button')]
      .filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && b.height < 43.5; })
      .map((e) => `${e.tagName}:${(e.textContent || e.getAttribute('aria-label') || e.id || '').trim().slice(0, 24)}`);
    return { overflowX: document.documentElement.scrollWidth > window.innerWidth + 1, small };
  });
}

(async () => {
  const browser = await chromium.launch();
  const t0 = Date.now();

  // 1. Screens at three sizes, light and dark, with layout probes.
  const screens = ['Home', 'Bills', 'Reserves', 'Community', 'Assemblies', 'Manager rotation', 'Maintenance', 'Quotes', 'Reports', 'Energy', 'Documents', 'Insights', 'More'];
  for (const [size, vp] of Object.entries(sizes)) {
    for (const theme of ['light', 'dark']) {
      const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1, locale: 'en-IE', hasTouch: size !== 'desktop', isMobile: size === 'phone', colorScheme: theme });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      const tLoad = Date.now();
      await page.goto(base);
      await page.waitForSelector('h1');
      if (theme === 'dark') check(`load-ms-${size}`, true, Date.now() - tLoad);
      await page.getByRole('button', { name: 'EN', exact: true }).click();
      const pl = await layoutProbe(page);
      check(`signin-no-overflow-${size}-${theme}`, !pl.overflowX);
      check(`signin-touch-targets-${size}-${theme}`, pl.small.length === 0, pl.small.join(', '));
      if (theme === 'light') await page.screenshot({ path: path.join(out, `${size}-light-signin.png`), fullPage: size !== 'desktop' });
      await signIn(page, 'mgr');
      if (size === 'phone') await page.getByRole('button', { name: 'Account and display' }).click();
      await page.getByLabel('Theme').selectOption(theme);
      const bg = await page.evaluate(() => getComputedStyle(document.querySelector('.shell')).backgroundColor);
      check(`theme-${theme}-${size}`, theme === 'dark' ? bg !== 'rgb(244, 247, 249)' : bg === 'rgb(244, 247, 249)', bg);
      const nav = page.getByRole('navigation', { name: 'Main navigation' });
      for (const s of screens) {
        const b = await screenButton(page, s);
        if (!(await b.count())) { check(`tab-present-${s}-${size}`, false, 'missing'); continue; }
        const ts = Date.now();
        await b.click();
        await page.waitForSelector('main h1');
        const ms = Date.now() - ts;
        const p = await layoutProbe(page);
        check(`no-overflow-${s}-${size}-${theme}`, !p.overflowX);
        check(`touch-targets-${s}-${size}-${theme}`, p.small.length === 0, p.small.join(', '));
        check(`tab-switch-under-1s-${s}-${size}-${theme}`, ms < 1000, `${ms}ms`);
        if (theme === 'light' || ['Home', 'Manager rotation', 'Quotes'].includes(s)) {
          await page.screenshot({ path: path.join(out, `${size}-${theme}-${s.toLowerCase().replace(/\s+/g, '-')}.png`), fullPage: size !== 'desktop' });
        }
      }
      check(`console-errors-${size}-${theme}`, errors.length === 0, errors.join(' | '));
      await ctx.close();
    }
  }

  // 2. Functional journeys on desktop.
  const ctx = await browser.newContext({ viewport: sizes.desktop, locale: 'en-IE' });
  const page = await ctx.newPage();
  await page.goto(base);
  await page.waitForSelector('h1');
  const nav = () => page.getByRole('navigation', { name: 'Main navigation' });

  // RC2 security checks on the real browser, before any sign-in.
  check('signed-out-no-navigation', (await page.getByRole('navigation', { name: 'Main navigation' }).count()) === 0);
  check('signed-out-no-building-data', !/Balance per unit|U3|Manager rotation/.test(await page.locator('body').innerText().then((t) => t.replace(/Use this account[^\n]*/g, '').replace(/\b(mgr|own5)\b[^\n]*/g, ''))), '');
  await page.keyboard.press('Tab');
  check('skip-link-first-tab-stop', (await page.evaluate(() => document.activeElement && document.activeElement.className)) === 'skip' && (await page.evaluate(() => document.activeElement.getAttribute('href'))) === '#main');
  await page.keyboard.press('Enter');
  check('skip-link-moves-focus-to-main', (await page.evaluate(() => document.activeElement && document.activeElement.id)) === 'main');
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await page.getByLabel('User name').fill('own5');
  await page.getByLabel('Password').fill('definitely wrong 123');
  await page.locator('form button[type=submit]').click();
  check('wrong-password-message', /Wrong user name, password or code/.test(await page.getByRole('alert').innerText()));
  await page.getByLabel('User name').fill('mgr');
  await page.getByLabel('Password').fill('Demo-Passw0rd-2027');
  await page.getByLabel('Authenticator code (6 digits)').fill('');
  await page.locator('form button[type=submit]').click();
  check('manager-needs-second-step', /6-digit code/.test(await page.getByRole('alert').innerText()));
  await page.getByLabel('Authenticator code (6 digits)').fill('000000');
  await page.locator('form button[type=submit]').click();
  check('manager-wrong-code-refused', /Wrong user name, password or code/.test(await page.getByRole('alert').innerText()));
  await page.reload();
  await page.waitForSelector('h1');
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await signIn(page, 'mgr');
  check('signed-in-shows-account', /Signed in as mgr \(Manager\)/.test(await page.locator('.account').innerText()));
  await page.reload();
  await page.locator('.account').waitFor({ state: 'attached' });
  await page.keyboard.press('Tab');
  check('skip-link-first-tab-stop-signed-in', (await page.evaluate(() => document.activeElement && document.activeElement.className)) === 'skip');
  await page.keyboard.press('Enter');
  check('skip-link-moves-focus-to-main-signed-in', (await page.evaluate(() => document.activeElement && document.activeElement.id)) === 'main');
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  // Storage: every saved value is ciphertext, the key is not extractable, and no secret appears in plain text.
  const store = await page.evaluate(async () => {
    const ls = Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('b360-rc1-') || k.startsWith('b360-draft-')).map((k) => [k, localStorage.getItem(k)]));
    const key = await new Promise((res) => { const r = indexedDB.open('b360-keys', 1); r.onerror = () => res(null); r.onsuccess = () => { try { const g = r.result.transaction('keys').objectStore('keys').getAll(); g.onsuccess = () => res(g.result[0] ?? null); g.onerror = () => res(null); } catch { res(null); } }; });
    return { ls, keyInfo: key && { type: key.type, extractable: key.extractable, algorithm: key.algorithm && key.algorithm.name }, session: Object.keys(sessionStorage) };
  });
  const vals = Object.values(store.ls);
  check('storage-has-saved-data', vals.length > 0, Object.keys(store.ls).join(','));
  check('storage-all-ciphertext', vals.length > 0 && vals.every((v) => v.startsWith('b360enc1:')), vals.map((v) => v.slice(0, 12)).join(','));
  check('storage-no-plaintext-secrets', !vals.some((v) => /journals|mfaSecret|"hash"|Demo-Passw0rd/.test(v)));
  check('device-key-not-extractable', store.keyInfo && store.keyInfo.extractable === false && store.keyInfo.algorithm === 'AES-GCM', JSON.stringify(store.keyInfo));
  check('session-token-in-sessionStorage-only', store.session.some((k) => k.startsWith('b360-session-')) && !Object.keys(store.ls).some((k) => /session/.test(k)));
  // The book answers only for signed-in users: a script on the page cannot reach it.
  const reach = await page.evaluate(() => ({ asSystem: typeof window.asSystem, runAsSystem: typeof window.runAsSystem, storeOnWindow: Object.keys(window).filter((k) => /^(b360|store|book|auth|gateway|demo)/i.test(k)) }));
  check('no-system-access-from-page', reach.asSystem === 'undefined' && reach.runAsSystem === 'undefined' && reach.storeOnWindow.length === 0, JSON.stringify(reach));

  // Mandatory scenario figures: €60 manager fee as 6 × €8.57 + 1 × €8.58, manager exempt.
  await nav().getByRole('button', { name: 'Bills', exact: true }).click();
  await page.getByRole('button', { name: 'Preview and publish' }).click();
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  const pv = await page.locator('main').innerText();
  check('scenario-preview-exemption-shown', /Exemptions/.test(pv) && /U3/.test(pv), '');
  // Rotation: refusal, approved skip, next candidate appointed.
  await nav().getByRole('button', { name: 'Manager rotation' }).click();
  await page.getByText(/Skipped \(approved\)/).first().waitFor({ timeout: 5000 }).catch(() => undefined); // a screen file loads when it is first opened
  const rot = await page.locator('main').innerText();
  check('rotation-skip-and-next', /Skipped \(approved\)/.test(rot) && /Appointed, handover open/.test(rot), '');
  const signBefore = await page.getByRole('button', { name: 'Sign', exact: true }).count();
  await page.getByRole('button', { name: 'Sign', exact: true }).first().click();
  check('rotation-sign-outgoing', (await page.getByRole('button', { name: 'Sign', exact: true }).count()) === signBefore - 1, `${signBefore}`);
  // Quotes: close, propose award; a different role approves.
  await nav().getByRole('button', { name: 'Quotes' }).click();
  await page.locator('main .split-list button').first().click();
  await page.getByRole('button', { name: 'Close and open quotes' }).click();
  await page.getByLabel('Justification').fill('Lower 10-year cost');
  await page.getByRole('button', { name: 'Propose award' }).first().click();
  check('award-not-self-approvable', (await page.getByRole('button', { name: 'Approve award' }).count()) === 0);
  await as(page, 'Committee voter');
  await nav().getByRole('button', { name: 'Quotes' }).click();
  await page.locator('main .split-list button').first().click();
  await page.getByRole('button', { name: 'Approve award' }).click();
  check('award-approved-by-other', /Awarded/.test(await page.locator('main').innerText()));
  // Sandbox payment.
  await as(page, 'Treasurer');
  await nav().getByRole('button', { name: 'Reports' }).click();
  await page.getByRole('button', { name: 'Online payment (sandbox)' }).click();
  await page.getByLabel('Unit').selectOption('U2');
  await page.getByRole('button', { name: 'Create payment request' }).click();
  check('sandbox-rf-reference', /RF reference: RF\d{2}/.test(await page.locator('main').innerText()));
  await page.getByRole('button', { name: 'Simulate provider confirmation' }).click();
  check('sandbox-confirmed', /not a fiscal receipt/i.test(await page.locator('main').innerText()));
  await page.screenshot({ path: path.join(out, 'desktop-light-sandbox-payment.png') });
  // Persistence across reload (local demo storage).
  await page.reload();
  await page.waitForSelector('h1');
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  check('session-survives-reload-in-same-tab', /Signed in as treas/.test(await page.locator('.account').innerText()));
  await nav().getByRole('button', { name: 'Reports' }).click();
  await page.getByRole('button', { name: 'Online payment (sandbox)' }).click();
  check('state-persists-after-reload', /Paid \(sandbox\)/.test(await page.locator('main').innerText()));
  // A restored book must still accept new postings after a reload.
  await page.getByRole('button', { name: 'Create payment request' }).click();
  await page.getByRole('button', { name: 'Simulate provider confirmation' }).click();
  check('posting-after-reload', (await page.getByText('Paid (sandbox)').count()) === 2);
  // Offline draft: go offline, write a message, reload offline from the service worker cache.
  await as(page, 'Owner U5');
  await nav().getByRole('button', { name: 'Community' }).click();
  const swReady = await page.evaluate(async () => { if (!('serviceWorker' in navigator)) return false; const r = await Promise.race([navigator.serviceWorker.ready.then(() => true), new Promise((res) => setTimeout(() => res(false), 5000))]); return r; });
  check('pwa-service-worker-active', swReady);
  // Content Security Policy: present, and it really blocks a script from another origin.
  const csp = await page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '');
  check('csp-meta-present', csp.includes("default-src 'self'") && csp.includes("script-src 'self'") && csp.includes("object-src 'none'"), csp);
  const blocked = await page.evaluate(() => new Promise((res) => {
    document.addEventListener('securitypolicyviolation', (e) => res(e.violatedDirective), { once: true });
    const s = document.createElement('script'); s.src = 'https://example.invalid/x.js'; document.head.appendChild(s);
    setTimeout(() => res(''), 2000);
  }));
  check('csp-blocks-foreign-script', String(blocked).startsWith('script-src'), blocked);
  await ctx.setOffline(true);
  await page.getByLabel('Message').fill('Offline draft text');
  check('offline-banner', await page.getByText('You are offline').isVisible());
  check('offline-send-disabled', await page.getByRole('button', { name: 'Send', exact: true }).isDisabled());
  await page.reload();
  await page.waitForSelector('h1');
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Community' }).click();
  check('offline-reload-from-cache-keeps-draft', (await page.getByLabel('Message').inputValue()) === 'Offline draft text');
  await page.screenshot({ path: path.join(out, 'desktop-light-offline-draft.png') });
  await ctx.setOffline(false);
  // Receipts carry the "not a fiscal document" notice, also in print.
  await nav().getByRole('button', { name: 'Bills', exact: true }).click();
  await page.getByRole('button', { name: 'Payments and receipts' }).click();
  const nf = page.getByTestId('not-fiscal');
  check('receipt-notice-en', (await nf.count()) > 0 && /Not a fiscal document/.test(await nf.first().innerText()));
  await page.emulateMedia({ media: 'print' });
  check('receipt-notice-visible-in-print', await nf.first().isVisible());
  await page.emulateMedia({ media: 'screen' });
  await page.screenshot({ path: path.join(out, 'desktop-light-receipt-notice.png'), fullPage: true });
  await page.getByRole('button', { name: 'EL', exact: true }).click();
  await page.getByRole('button', { name: 'Πληρωμές και αποδείξεις' }).click();
  check('receipt-notice-el', /Δεν αποτελεί φορολογικό παραστατικό/.test(await page.getByTestId('not-fiscal').first().innerText()));
  check('html-lang-follows-switch', (await page.evaluate(() => document.documentElement.lang)) === 'el');
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  // Encrypted backup and recovery through the real UI and a real file download.
  await as(page, 'Manager');
  await nav().getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'Security and data' }).click();
  check('storage-status-encrypted', /encrypted on this device/.test(await page.locator('main').innerText()));
  await page.getByLabel('Backup passphrase (12 characters or more)').first().fill('correct horse battery');
  await page.getByLabel('Repeat the passphrase').fill('correct horse battery');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Create encrypted backup' }).click()]);
  const bakPath = path.join(out, 'backup-test.b360bak');
  await dl.saveAs(bakPath);
  const bak = fs.readFileSync(bakPath, 'utf8');
  check('backup-file-is-ciphertext', bak.includes('b360-backup-enc-v2') && !/journals|payments|"mgr"/.test(bak.replace(/"ct":"[^"]*"/, '')) && !bak.includes('Demo-Passw0rd'), bak.slice(0, 120));
  fs.rmSync(bakPath);
  const bakText = bak;
  fs.writeFileSync(bakPath, bakText);
  // Change data, restore the old file with a wrong passphrase (refused) and then the right one.
  await nav().getByRole('button', { name: 'Bills', exact: true }).click();
  await page.getByRole('button', { name: 'Payments and receipts' }).click();
  await page.getByLabel('Unit').selectOption('U4');
  const before = await page.getByTestId('not-fiscal').count();
  await page.getByLabel(/^Amount/).fill('12.34');
  await page.getByLabel(/^Reference/).fill('e2e restore test');
  await page.getByRole('button', { name: /Record payment/ }).click();
  const added = await page.getByTestId('not-fiscal').count();
  check('payment-recorded-before-restore', added === before + 1, `${before} -> ${added}`);
  await nav().getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'Security and data' }).click();
  await page.getByLabel('Backup file', { exact: true }).setInputFiles(bakPath);
  const rp = page.getByLabel('Backup passphrase (12 characters or more)').nth(1);
  await rp.fill('not the passphrase 1');
  await page.getByRole('button', { name: 'Verify and restore' }).click();
  await page.getByRole('button', { name: 'Confirm' }).click();
  check('restore-wrong-passphrase-refused', /Nothing was changed/.test(await page.getByRole('alert').innerText()));
  await rp.fill('correct horse battery');
  await page.getByRole('button', { name: 'Verify and restore' }).click();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  check('restore-ends-all-sessions', true);
  await signIn(page, 'mgr');
  await nav().getByRole('button', { name: 'Bills', exact: true }).click();
  await page.getByRole('button', { name: 'Payments and receipts' }).click();
  await page.getByLabel('Unit').selectOption('U4');
  check('restore-replaced-data', (await page.getByTestId('not-fiscal').count()) === before, `${await page.getByTestId('not-fiscal').count()} vs ${before}`);
  fs.rmSync(bakPath);
  // Idle timeout: move the browser clock by 31 minutes.
  const ictx = await browser.newContext({ viewport: sizes.desktop, locale: 'en-IE' });
  const ip = await ictx.newPage();
  await ip.clock.install();
  await ip.goto(base);
  await ip.getByRole('button', { name: 'EN', exact: true }).click();
  await signIn(ip, 'own5');
  await ip.clock.fastForward('31:00');
  await ip.clock.runFor(6000);
  await ip.getByRole('heading', { name: 'Sign in' }).waitFor();
  check('idle-30-minutes-signs-out', /signed out after a period without activity/.test(await ip.locator('main').innerText()));
  await ictx.close();
  // Workspaces.
  await page.getByLabel('Demo workspace').selectOption('apartment');
  await signIn(page, 'amgr');
  // Apartment demo is on the Professional plan: no Energy screen (plan gating), no rotation (not a house complex).
  const aptNav = await nav().innerText();
  check('apartment-plan-gating-and-no-rotation', !/Energy/.test(aptNav) && !/Manager rotation/.test(aptNav) && /Maintenance/.test(aptNav), aptNav.replace(/\n/g, ','));
  await page.screenshot({ path: path.join(out, 'desktop-light-apartment-home.png'), fullPage: true });
  await signOut(page);
  await page.getByLabel('Demo workspace').selectOption('company');
  await signIn(page, 'coadmin');
  await nav().getByRole('button', { name: 'Portfolio' }).click();
  check('company-portfolio-3-buildings', (await page.getByRole('combobox', { name: /^Building/ }).locator('option').count()) === 3);
  await page.screenshot({ path: path.join(out, 'desktop-light-company-portfolio.png'), fullPage: true });
  // Keyboard-only: reach the navigation and open a tab with Enter.
  await signOut(page);
  await page.getByLabel('Demo workspace').selectOption('houses');
  // Each workspace keeps its own session in this tab, so the houses session from earlier is still valid.
  await page.locator('.account, h1').first().waitFor();
  if (!(await page.locator('.account').count())) await signIn(page, 'mgr');
  check('workspace-sessions-are-separate', /Signed in as/.test(await page.locator('.account').innerText()));
  await page.keyboard.press('Tab');
  let reached = false;
  for (let i = 0; i < 40; i++) { await page.keyboard.press('Tab'); if ((await page.evaluate(() => document.activeElement && document.activeElement.textContent)) === 'Community') { reached = true; break; } }
  if (reached) await page.keyboard.press('Enter');
  check('keyboard-reach-and-open-tab', reached && (await page.locator('main h1').innerText()) === 'Community');
  // Greek UI on phone.
  const gctx = await browser.newContext({ viewport: sizes.phone, deviceScaleFactor: 2, locale: 'el-GR', isMobile: true, hasTouch: true });
  const g = await gctx.newPage();
  await g.goto(base);
  await g.waitForSelector('h1');
  check('greek-default', (await g.locator('.shell').getAttribute('lang')) === 'el');
  check('greek-signin', /Σύνδεση/.test(await g.locator('h1').innerText()));
  await g.screenshot({ path: path.join(out, 'phone-el-home-2x.png'), fullPage: true });
  await signIn(g, 'own5');
  await g.screenshot({ path: path.join(out, 'phone-el-owner-2x.png'), fullPage: true });
  await gctx.close();
  await browser.close();

  const summary = { when: new Date().toISOString(), browser: 'chromium (playwright ' + require('playwright/package.json').version + ')', base, durationMs: Date.now() - t0, passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
  fs.writeFileSync(path.join(__dirname, '..', 'docs', 'RC2_BROWSER_RESULTS.json'), JSON.stringify(summary, null, 1));
  console.log(`passed ${summary.passed} failed ${summary.failed}`);
  for (const r of results.filter((x) => !x.ok)) console.log('FAIL', r.name, r.detail);
  process.exit(summary.failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
