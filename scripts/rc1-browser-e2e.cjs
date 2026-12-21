// SUPERSEDED in RC2: sign-in is now required, so this RC1 suite no longer runs. Use scripts/rc2-browser-e2e.cjs. Kept as RC1 evidence.
// RC1 real-browser end-to-end check (Chromium via a globally installed Playwright; not a repo dependency).
// Needs: pnpm --filter @b360/web build && pnpm --filter @b360/web exec vite preview --port 4173 --strictPort
// Run:   NODE_PATH=$(npm root -g) node scripts/rc1-browser-e2e.cjs
// Output: docs/screenshots/rc1/*.png and docs/RC1_BROWSER_RESULTS.json (pass/fail per check, timings, console errors).
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const out = path.join(__dirname, '..', 'docs', 'screenshots', 'rc1');
fs.mkdirSync(out, { recursive: true });
const base = process.env.B360_URL || 'http://localhost:4173/';
const sizes = { phone: { width: 390, height: 844 }, tablet: { width: 1024, height: 768 }, desktop: { width: 1440, height: 900 } };
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 400) }); };
const PERSONA = 'Demo persona (not a login)';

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
      await page.getByLabel('Theme').selectOption(theme);
      const bg = await page.evaluate(() => getComputedStyle(document.querySelector('.shell')).backgroundColor);
      check(`theme-${theme}-${size}`, theme === 'dark' ? bg !== 'rgb(244, 247, 249)' : bg === 'rgb(244, 247, 249)', bg);
      const nav = page.getByRole('navigation', { name: 'Main navigation' });
      for (const s of screens) {
        const b = nav.getByRole('button', { name: s, exact: true });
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
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  const nav = () => page.getByRole('navigation', { name: 'Main navigation' });

  // Mandatory scenario figures: €60 manager fee as 6 × €8.57 + 1 × €8.58, manager exempt.
  await nav().getByRole('button', { name: 'Bills', exact: true }).click();
  await page.getByRole('button', { name: 'Preview and publish' }).click();
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  const pv = await page.locator('main').innerText();
  check('scenario-preview-exemption-shown', /Exemptions/.test(pv) && /U3/.test(pv), '');
  // Rotation: refusal, approved skip, next candidate appointed.
  await nav().getByRole('button', { name: 'Manager rotation' }).click();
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
  await page.getByLabel(PERSONA).selectOption({ label: 'Committee voter' });
  await nav().getByRole('button', { name: 'Quotes' }).click();
  await page.locator('main .split-list button').first().click();
  await page.getByRole('button', { name: 'Approve award' }).click();
  check('award-approved-by-other', /Awarded/.test(await page.locator('main').innerText()));
  // Sandbox payment.
  await page.getByLabel(PERSONA).selectOption({ label: 'Treasurer' });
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
  await page.getByLabel(PERSONA).selectOption({ label: 'Treasurer' });
  await nav().getByRole('button', { name: 'Reports' }).click();
  await page.getByRole('button', { name: 'Online payment (sandbox)' }).click();
  check('state-persists-after-reload', /Paid \(sandbox\)/.test(await page.locator('main').innerText()));
  // A restored book must still accept new postings after a reload.
  await page.getByRole('button', { name: 'Create payment request' }).click();
  await page.getByRole('button', { name: 'Simulate provider confirmation' }).click();
  check('posting-after-reload', (await page.getByText('Paid (sandbox)').count()) === 2);
  // Offline draft: go offline, write a message, reload offline from the service worker cache.
  await page.getByLabel(PERSONA).selectOption({ label: 'Owner U5' });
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
  await page.getByLabel(PERSONA).selectOption({ label: 'Owner U5' });
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Community' }).click();
  check('offline-reload-from-cache-keeps-draft', (await page.getByLabel('Message').inputValue()) === 'Offline draft text');
  await page.screenshot({ path: path.join(out, 'desktop-light-offline-draft.png') });
  await ctx.setOffline(false);
  // Workspaces.
  await page.getByLabel('Demo workspace').selectOption('apartment');
  await page.waitForSelector('h1');
  // Apartment demo is on the Professional plan: no Energy screen (plan gating), no rotation (not a house complex).
  const aptNav = await nav().innerText();
  check('apartment-plan-gating-and-no-rotation', !/Energy/.test(aptNav) && !/Manager rotation/.test(aptNav) && /Maintenance/.test(aptNav), aptNav.replace(/\n/g, ','));
  await page.screenshot({ path: path.join(out, 'desktop-light-apartment-home.png'), fullPage: true });
  await page.getByLabel('Demo workspace').selectOption('company');
  await page.waitForSelector('h1');
  await nav().getByRole('button', { name: 'Portfolio' }).click();
  check('company-portfolio-3-buildings', (await page.getByRole('combobox', { name: /^Building/ }).locator('option').count()) === 3);
  await page.screenshot({ path: path.join(out, 'desktop-light-company-portfolio.png'), fullPage: true });
  // Keyboard-only: reach the navigation and open a tab with Enter.
  await page.getByLabel('Demo workspace').selectOption('houses');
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
  await g.screenshot({ path: path.join(out, 'phone-el-home-2x.png'), fullPage: true });
  await g.getByLabel('Ρόλος επίδειξης (όχι σύνδεση)').selectOption({ label: 'Ιδιοκτήτης U5' });
  await g.screenshot({ path: path.join(out, 'phone-el-owner-2x.png'), fullPage: true });
  await gctx.close();
  await browser.close();

  const summary = { when: new Date().toISOString(), browser: 'chromium (playwright ' + require('playwright/package.json').version + ')', base, durationMs: Date.now() - t0, passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
  fs.writeFileSync(path.join(__dirname, '..', 'docs', 'RC1_BROWSER_RESULTS.json'), JSON.stringify(summary, null, 1));
  console.log(`passed ${summary.passed} failed ${summary.failed}`);
  for (const r of results.filter((x) => !x.ok)) console.log('FAIL', r.name, r.detail);
  process.exit(summary.failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
