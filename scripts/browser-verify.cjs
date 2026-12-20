// Manual real-browser check (not in CI). Needs a globally installed Playwright with Chromium and `pnpm --filter @b360/web build && pnpm --filter @b360/web exec vite preview --port 4173`.
// Run: NODE_PATH=$(npm root -g) node scripts/browser-verify.cjs. Writes screenshots to docs/screenshots and prints overflow, 44px target and keyboard results.
const { chromium } = require('playwright');
const out = require('path').join(__dirname, '..', 'docs', 'screenshots');
const base = 'http://localhost:4173/';
const sizes = { phone: { width: 390, height: 844 }, tablet: { width: 820, height: 1180 }, desktop: { width: 1440, height: 900 } };
const report = [];
(async () => {
  const browser = await chromium.launch();
  for (const [name, vp] of Object.entries(sizes)) {
    const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 2, locale: 'el-GR', hasTouch: name !== 'desktop', isMobile: name === 'phone' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(base);
    await page.waitForSelector('h1');
    const checks = async (label) => {
      const r = await page.evaluate(() => {
        const small = [...document.querySelectorAll('button,select,input:not([type=checkbox]),a')].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && (b.height < 43.5 || (e.tagName === 'BUTTON' && b.width < 43.5)) && !e.classList.contains('skip'); }).map((e) => `${e.tagName}:${(e.textContent || e.id).slice(0, 20)}:${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`);
        return { overflowX: document.documentElement.scrollWidth > window.innerWidth + 1, small, lang: document.documentElement.querySelector('.shell').lang };
      });
      report.push({ name, label, ...r });
    };
    await checks('home-el');
    await page.screenshot({ path: `${out}/${name}-manager-home-el.png`, fullPage: true });
    await page.getByRole('button', { name: 'Λογαριασμοί' }).click();
    await page.getByRole('button', { name: 'Καταστάσεις' }).click();
    await page.getByLabel('Κατοικία').selectOption('U1');
    await page.getByLabel('Μήνας').selectOption('2027-01');
    await checks('statement-u1-el');
    await page.screenshot({ path: `${out}/${name}-statement-exempt-u1-el.png`, fullPage: true });
    if (name === 'desktop') { await page.emulateMedia({ media: 'print' }); await page.pdf({ path: `${out}/statement-u1-el-sample.pdf`, format: 'A4' }); await page.emulateMedia({ media: 'screen' }); }
    await page.getByRole('button', { name: 'Προεπισκόπηση και έκδοση' }).click();
    await page.getByLabel('Μήνας').selectOption('2027-02');
    await page.getByRole('button', { name: 'Προεπισκόπηση', exact: true }).click();
    await checks('preview-el');
    await page.screenshot({ path: `${out}/${name}-preview-publish-el.png`, fullPage: true });
    await page.getByRole('button', { name: 'EN' }).click();
    await page.getByLabel('Demo persona (not a login)').selectOption({ label: 'Owner U5' });
    await checks('owner-en');
    await page.screenshot({ path: `${out}/${name}-owner-home-en.png`, fullPage: true });
    await page.getByRole('button', { name: 'Bills' }).click();
    await page.screenshot({ path: `${out}/${name}-owner-statement-en.png`, fullPage: true });
    await page.getByLabel('Demo persona (not a login)').selectOption({ label: 'Manager' });
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('button', { name: 'Services and rules' }).click();
    await checks('services-en');
    await page.screenshot({ path: `${out}/${name}-services-en.png`, fullPage: true });
    report.push({ name, label: 'console-errors', errors });
    await ctx.close();
  }
  // keyboard-only journey in a real browser
  const ctx = await browser.newContext({ viewport: sizes.desktop, locale: 'en-IE' });
  const page = await ctx.newPage();
  await page.goto(base);
  await page.keyboard.press('Tab'); // skip link
  const first = await page.evaluate(() => document.activeElement.textContent);
  let reached = false;
  for (let i = 0; i < 20; i++) { await page.keyboard.press('Tab'); const t = await page.evaluate(() => document.activeElement.textContent); if (t === 'Bills') { reached = true; break; } }
  await page.keyboard.press('Enter');
  const heading = await page.locator('h1').first().textContent();
  const focusVisible = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return s.outlineStyle + ' ' + s.outlineWidth; });
  report.push({ keyboard: { first, reached, heading, focusVisible } });
  await browser.close();
  console.log(JSON.stringify(report, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
