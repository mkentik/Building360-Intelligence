// Structure wizard real-browser check (Chromium via a globally installed Playwright; not a repo dependency).
// Needs: pnpm --filter @b360/web build && pnpm --filter @b360/web exec vite preview --port 4173 --strictPort
// Run:   NODE_PATH=$(npm root -g) node scripts/structure-browser-e2e.cjs
// Output: docs/screenshots/structure/*.png and docs/STRUCTURE_BROWSER_RESULTS.json
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const out = path.join(__dirname, '..', 'docs', 'screenshots', 'structure');
fs.mkdirSync(out, { recursive: true });
const base = process.env.B360_URL || 'http://localhost:4173/';
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 300) }); };
const sizes = { phone: { width: 390, height: 844 }, desktop: { width: 1440, height: 900 } };
(async () => {
  const browser = await chromium.launch();
  for (const [size, vp] of Object.entries(sizes)) {
    const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1, locale: 'en-IE', hasTouch: size === 'phone', isMobile: size === 'phone' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    try {
      await page.goto(base);
      await page.getByRole('heading', { name: /^(Sign in|Σύνδεση)$/ }).waitFor();
      await page.getByRole('button', { name: /mgr/ }).first().click();
      await page.locator('form button[type=submit]').click();
      await page.locator('.account').waitFor();
      await page.getByRole('button', { name: 'EN', exact: true }).click().catch(() => {});
      const nav = page.getByRole('navigation', { name: 'Main navigation' });
      let tab = nav.getByRole('button', { name: 'Structure', exact: true });
      if (!(await tab.count())) { await nav.getByRole('button', { name: 'More', exact: true }).click(); tab = page.getByRole('button', { name: 'Structure', exact: true }); }
      await tab.first().click();
      await page.getByRole('heading', { level: 1 }).filter({ hasText: /structure|Δομή/i }).waitFor();
      check(`${size}-open`, true);
      await page.screenshot({ path: path.join(out, `${size}-overview.png`), fullPage: size === 'phone' });
      await page.getByRole('button', { name: 'Setup wizard', exact: true }).click();
      await page.getByLabel('Name', { exact: true }).fill('Block Z');
      await page.getByLabel('Street').fill('Test Street');
      await page.getByLabel('Number', { exact: true }).fill('12');
      await page.getByLabel('Postal code').fill('10431');
      await page.getByLabel('City').fill('Athens');
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      await page.getByText(/Block Z/).first().waitFor();
      check(`${size}-add-building`, true);
      await page.screenshot({ path: path.join(out, `${size}-wizard.png`), fullPage: size === 'phone' });
      const probe = await page.evaluate(() => ({ overflowX: document.documentElement.scrollWidth > window.innerWidth + 1 }));
      check(`${size}-no-horizontal-overflow`, !probe.overflowX);
      await page.getByRole('button', { name: 'Import from file', exact: true }).click();
      await page.getByLabel(/file/i).first().waitFor();
      check(`${size}-import-tab`, true);
      await page.keyboard.press('Tab');
      check(`${size}-keyboard-focus`, await page.evaluate(() => document.activeElement && document.activeElement !== document.body));
    } catch (e) { check(`${size}-flow`, false, e.message.split('\n').slice(0,3).join(' ')); await page.screenshot({ path: path.join(out, `${size}-FAIL.png`) }); }
    check(`${size}-no-console-errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  await browser.close();
  fs.writeFileSync(path.join(__dirname, '..', 'docs', 'STRUCTURE_BROWSER_RESULTS.json'), JSON.stringify({ date: new Date().toISOString().slice(0, 10), results }, null, 1));
  const bad = results.filter((r) => !r.ok);
  console.log(`${results.length - bad.length}/${results.length} passed`); bad.forEach((r) => console.log('FAIL', r.name, r.detail));
  process.exit(bad.length ? 1 : 0);
})();
