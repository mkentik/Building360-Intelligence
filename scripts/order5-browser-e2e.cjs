// Order 5 real-browser check: setup wizard, setup guide, payments, contracts, incidents and the daily screens.
// Sizes 320/360/390, tablet and desktop, English and Greek, light and dark. Playwright is global, not a repo dependency.
// Needs: pnpm --filter @b360/web build && pnpm --filter @b360/web exec vite preview --port 4173 --strictPort
// Run:   node scripts/order5-browser-e2e.cjs      Output: docs/screenshots/order5/*.png, docs/ORDER5_BROWSER_RESULTS.json
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const out = path.join(__dirname, '..', 'docs', 'screenshots', 'order5');
fs.mkdirSync(out, { recursive: true });
const base = process.env.B360_URL || 'http://localhost:4173/';
const results = [];
const KEEP = ['320-en-light', '390-el-light', '390-en-dark', 'tablet-en-light', 'desktop-el-light']; // screenshots kept in the repository
const cases = [
  { n: '320-el-light', w: 320, h: 640, l: 'el', c: 'light' },
  { n: '320-en-light', w: 320, h: 640, l: 'en', c: 'light' }, { n: '360-el-dark', w: 360, h: 740, l: 'el', c: 'dark' },
  { n: '390-en-dark', w: 390, h: 844, l: 'en', c: 'dark' }, { n: '390-el-light', w: 390, h: 844, l: 'el', c: 'light' },
  { n: 'tablet-en-light', w: 820, h: 1180, l: 'en', c: 'light' }, { n: 'tablet-el-dark', w: 1180, h: 820, l: 'el', c: 'dark' },
  { n: 'desktop-en-dark', w: 1440, h: 900, l: 'en', c: 'dark', mouse: true }, { n: 'desktop-el-light', w: 1440, h: 900, l: 'el', c: 'light', mouse: true },
];
// Everything a person can press in the page: inside the width, at least 44 px high (24 px for a checkbox inside a label), and not under something else.
const probe = () => {
  const bad = [];
  const vw = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > vw + 1) {
    const wide = [...document.querySelectorAll('main *')].filter((e) => !e.closest('.tablewrap') && e.getBoundingClientRect().right > vw + 1).slice(-2).map((e) => `${e.tagName}.${e.className}:${(e.textContent || '').slice(0, 40)}`);
    bad.push(`page scrolls sideways: ${document.documentElement.scrollWidth} > ${vw} (${wide.join(', ')})`);
  }
  for (const e of document.querySelectorAll('main button, main input, main select, main textarea, main summary')) {
    if (!e.checkVisibility()) continue;
    e.scrollIntoView({ block: 'center' });
    const r = e.getBoundingClientRect();
    if (r.width === 0) continue;
    const name = (e.textContent || e.id || e.tagName).trim().slice(0, 40);
    const inScroller = e.closest('.tablewrap, .subnav');
    if (!inScroller && (r.left < -1 || r.right > vw + 1)) bad.push(`outside: ${name}`);
    const box = e.matches('input[type=checkbox],input[type=radio]') ? (e.closest('label') || e).getBoundingClientRect() : r;
    if (box.height < 43.5) bad.push(`small ${box.height.toFixed(0)}px: ${name}`);
    if (!inScroller && !e.disabled) {
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (top && top !== e && !e.contains(top) && !top.contains(e)) bad.push(`covered by ${top.className || top.tagName}: ${name}`);
    }
  }
  // The phone bar shows all five groups without scrolling and without cutting a word; the page title is on the first screen.
  const bar = document.querySelector('.nav-phone');
  if (bar) {
    if (bar.scrollWidth > bar.clientWidth + 1) bad.push(`bottom bar scrolls: ${bar.scrollWidth} > ${bar.clientWidth}`);
    for (const b of bar.querySelectorAll('button')) { const r = document.createRange(); r.selectNodeContents(b); if (r.getClientRects().length > 1 || b.scrollWidth > b.clientWidth + 1) bad.push(`bottom bar label broken: ${b.textContent}`); }
    window.scrollTo(0, 0);
    const h = document.querySelector('main h1'); const y = h ? h.getBoundingClientRect().bottom : 0;
    if (y > bar.getBoundingClientRect().top) bad.push(`title below the first screen: ${y.toFixed(0)}`);
  }
  return [...new Set(bad)];
};
async function run(browser, k) {
  const add = (name, ok, detail = '') => results.push({ name: `${k.n}: ${name}`, ok: Boolean(ok), detail: String(detail).slice(0, 400) });
  const ctx = await browser.newContext({ viewport: { width: k.w, height: k.h }, deviceScaleFactor: 2, hasTouch: !k.mouse, isMobile: !k.mouse, colorScheme: k.c, locale: 'en-IE' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const press = async (loc) => (k.mouse ? loc.click() : loc.tap());
  const btn = (name) => page.getByRole('button', { name, exact: typeof name === 'string' }).first();
  const signIn = async (who) => { await press(page.getByRole('button', { name: new RegExp(who) }).first()); await press(page.locator('form button[type=submit]').first()); await page.locator('.account').waitFor({ state: 'attached' }); };
  // Phones have five groups at the bottom and the screens of the group at the top of the page.
  const G = k.l === 'en' ? { fin: 'Finances', prop: 'Property', task: 'Tasks', more: 'More' } : { fin: 'Οικονομικά', prop: 'Ακίνητο', task: 'Εργασίες', more: 'Άλλα' };
  const tab = async (name, grp) => {
    if (k.w >= 768) return press(page.locator('nav.nav').getByRole('button', { name, exact: typeof name === 'string' }).first());
    await press(page.locator('nav.nav-phone').getByRole('button', { name: G[grp], exact: true }));
    await press(page.locator('nav.screens').getByRole('button', { name, exact: typeof name === 'string' }).first());
  };
  const look = async (id) => { const b = await page.evaluate(probe); add(`${id} layout`, b.length === 0, b.slice(0, 6).join('; ')); await page.evaluate(() => window.scrollTo(0, 0)); if (KEEP.includes(k.n)) await page.screenshot({ path: path.join(out, `${k.n}-${id}.jpg`), type: 'jpeg', quality: 75 }); };
  const part = async (name, fn) => { try { await fn(); add(name, true); } catch (e) { add(name, false, e.message.split('\n').slice(0, 3).join(' ')); await page.screenshot({ path: path.join(out, `FAIL-${k.n}-${name.replace(/\W+/g, '-')}.png`) }); } };
  const en = k.l === 'en';
  const g = (e, l) => (en ? e : l);
  await part('sign in', async () => { await page.goto(base); await page.getByRole('heading', { name: /^(Sign in|Σύνδεση)$/ }).waitFor(); await btn(en ? 'EN' : 'ΕΛ').click().catch(async () => { await page.getByRole('button', { name: en ? /^EN/ : /^(ΕΛ|EL|GR)/ }).first().click(); }); await signIn('mgr'); await look('home'); });
  await part('setup guide: account and trial month', async () => {
    await tab(g('Setup', 'Ρύθμιση'), 'prop'); await look('setup');
    await press(btn(g('Bank account on bills', 'Τραπεζικός λογαριασμός στους λογαριασμούς')));
    await page.getByLabel('IBAN', { exact: true }).fill('GR16 0110 1250 0000 0001 2300 695'); await page.getByLabel(g('Account holder', 'Δικαιούχος λογαριασμού')).fill('Synthetic house');
    await press(btn(g('Save account', 'Αποθήκευση λογαριασμού'))); await page.getByText(/GR16 0110 1250/).first().waitFor();
    await press(btn(g('Services and allocation', 'Υπηρεσίες και κατανομή'))); await page.getByLabel(g('Manager fee (EUR)', 'Αμοιβή διαχειριστή (EUR)')).fill('60');
    await press(btn(g('Calculate', 'Υπολογισμός'))); await page.getByText(g(/add up to exactly/, /αθροίζουν ακριβώς/)).waitFor(); await look('setup-trial');
  });
  await part('payments: threshold', async () => {
    await tab(g('Payments', 'Πληρωμές'), 'fin'); await look('payments');
    await page.getByLabel(g(/Approval threshold/, /όριο/i)).first().fill('300'); await page.getByLabel(g(/Decision reference/, /^Απόφαση|απόφασης/i)).first().fill('Synthetic');
    await press(btn(g('Save threshold', /Αποθήκευση ορίου/))); await page.locator('.okmsg').first().waitFor();
  });
  await part('bills', async () => { await tab(g('Bills', 'Λογαριασμοί'), 'fin'); await look('bills'); });
  await part('finance reports: alerts, comparison, annual statement', async () => {
    await tab(g('Reports', 'Αναφορές'), 'fin');
    await press(btn(g('Alerts', 'Ειδοποιήσεις ορίων'))); await page.getByLabel(g(/operating cash is below/, /λειτουργικά διαθέσιμα είναι κάτω/)).fill('999999');
    await press(btn(g('Save the limits', 'Αποθήκευση ορίων'))); await page.getByText(g(/is below your limit of/, /κάτω από το όριό σας/)).waitFor(); await look('report-alerts');
    await press(btn(g('Comparison', 'Σύγκριση'))); await page.getByText(g('Total', 'Σύνολο'), { exact: true }).first().waitFor(); await look('report-compare');
    await press(btn(g('Annual statement', 'Ετήσια κατάσταση'))); await page.getByText(g('Balance at the end', 'Υπόλοιπο στο τέλος'), { exact: true }).waitFor(); await look('report-annual');
  });
  await part('contracts', async () => { await tab(g('Maintenance', 'Συντήρηση'), 'prop'); await press(btn(g('Contracts and parts', /Συμβάσεις/))); await page.locator('main details summary').first().click().catch(() => {}); await look('contracts'); });
  await part('incidents', async () => { await tab(g('Community', 'Κοινότητα'), 'task'); await press(btn(g('Requests and faults', 'Αιτήματα και βλάβες'))); await look('incidents'); });
  await part('announcement: draft, date, back to draft, publish', async () => {
    await press(btn(g('Announcements', 'Ανακοινώσεις')));
    await page.getByLabel(g('Title', 'Τίτλος'), { exact: true }).fill('Synthetic notice'); await page.getByLabel(g('Text', 'Κείμενο'), { exact: true }).fill('Water is off at 9');
    await page.getByLabel(g('For', 'Για'), { exact: true }).selectOption('owners'); await press(btn(g('Save as draft', 'Αποθήκευση ως πρόχειρο')));
    const card = page.getByRole('listitem', { name: /Synthetic notice/ }); const day = g(/Publish on/, /Δημοσίευση στις/);
    await card.getByLabel(day).fill('2027-12-20'); await press(card.getByRole('button', { name: g('Schedule', 'Προγραμματισμός') })); await card.getByText(/2027-12-20/).first().waitFor(); await look('announcement');
    await press(card.getByRole('button', { name: g('Back to draft', 'Επιστροφή σε πρόχειρο') })); await press(card.getByRole('button', { name: g('Publish now', 'Δημοσίευση τώρα') }));
    await card.getByRole('button', { name: g('Edit', 'Επεξεργασία') }).waitFor({ state: 'detached' });
  });
  await part('service rule: chosen units by share', async () => {
    await tab(k.w < 768 ? g('Settings and tools', 'Ρυθμίσεις και εργαλεία') : g('More', 'Περισσότερα'), 'more'); await press(btn(g('Services and rules', 'Υπηρεσίες και κανόνες')));
    await page.getByLabel(g('Copy settings from', 'Αντιγραφή ρυθμίσεων από')).selectOption('garden');
    await page.getByLabel(g('Method', 'Τρόπος'), { exact: true }).selectOption('shares');
    const total = page.getByLabel(g(/must add up to/, /πρέπει να έχουν άθροισμα/)); const all = await total.inputValue();
    await press(page.getByRole('group', { name: g('Units that take part', 'Κατοικίες που συμμετέχουν') }).locator('label').last());
    if (!(Number(await total.inputValue()) < Number(all))) throw new Error(`the total stayed at ${all}`);
    await look('service-rule');
  });
  await part('payment for a chosen charge', async () => {
    await tab(g('Bills', 'Λογαριασμοί'), 'fin'); await press(btn(g(/^Payments and/, /^Πληρωμές και/)));
    const charge = page.getByLabel(g('Which charge', 'Ποια χρέωση'));
    if (await charge.locator('option').count() < 2) throw new Error('no open charge to pick');
    await charge.selectOption({ index: 1 }); await look('payment-charge');
  });
  await part('debt plan: new agreement and end', async () => {
    await tab(g('Reports', 'Αναφορές'), 'fin'); await press(btn(g('Instalment plans', 'Διακανονισμοί')));
    await page.getByLabel(g('Invoice or decision reference', 'Τιμολόγιο ή απόφαση'), { exact: true }).fill('Synthetic 1'); await press(btn(g('Create plan', 'Δημιουργία διακανονισμού')));
    const last = page.getByRole('article').last(); const openPlan = async () => press(last.locator('summary'));
    await openPlan(); await look('debt-plan');
    await last.getByLabel(g(/New first due date/, /Νέα πρώτη δόση/)).fill('2027-05-31'); await last.getByLabel(g(/new agreement/, /νέας συμφωνίας/)).fill('Synthetic 2');
    await press(last.getByRole('button', { name: g('Save new agreement', 'Αποθήκευση νέας συμφωνίας') })); await page.getByText('2027-06-30').waitFor();
    if (await last.locator('details[open]').count() === 0) await openPlan();
    await last.getByLabel(g(/Reason for ending/, /Λόγος λήξης/)).fill('Synthetic'); await last.getByLabel(g(/^Evidence/, /^Αποδεικτικό/)).fill('Synthetic letter');
    await press(last.getByRole('button', { name: g('End the plan', 'Λήξη διακανονισμού') })); await last.getByText(g(/Cancelled/, /Ακυρώθηκε/)).waitFor();
  });
  await part('manager term: extension', async () => {
    await tab(g('Manager rotation', 'Εναλλαγή διαχειριστή'), 'task');
    await page.getByLabel(g('Months to add', 'Μήνες παράτασης')).fill('2'); await page.getByLabel(g('Decision for the extension', 'Απόφαση για την παράταση')).fill('Synthetic decision');
    await press(btn(g('Extend the term', 'Παράταση θητείας'))); await page.locator('.okmsg').first().waitFor(); await look('manager-term');
  });
  // Every small form for a record, opened together on its screen: nothing is cut, covered or too small to press.
  await part('record forms, all open', async () => {
    const forms = async (id, min) => {
      let n = 0;
      for (const b = page.locator('main .quick > button'); await b.count() > 0 && n < 40; n++) await press(b.first());
      if (n < min) throw new Error(`${id}: ${n} forms, expected at least ${min}`);
      const bad = await page.evaluate(probe); add(`${id} forms layout`, bad.length === 0, bad.slice(0, 6).join('; '));
    };
    await tab(g('Reserves', 'Αποθεματικά'), 'fin'); await forms('reserves', 3);
    await tab(g('Payments', 'Πληρωμές'), 'fin'); await forms('corrections', 3);
    await tab(g('Maintenance', 'Συντήρηση'), 'prop'); await press(btn(g('Equipment', 'Εξοπλισμός'))); await forms('equipment', 1);
    await press(btn(g('Contracts and parts', /Συμβάσεις/))); await forms('parts', 1);
    await tab(g('Quotes', 'Προσφορές'), 'prop'); await forms('suppliers', 2);
    await tab(g('Energy', 'Ενέργεια'), 'prop'); await forms('meters', 1);
    await tab(g('Manager rotation', 'Εναλλαγή διαχειριστή'), 'task'); await forms('rotation', 4);
    await tab(k.w < 768 ? g('Settings and tools', 'Ρυθμίσεις και εργαλεία') : g('More', 'Περισσότερα'), 'more');
    await press(btn(g('Owners and tenants', 'Ιδιοκτήτες και ενοικιαστές'))); await forms('owners', 2);
    await press(btn(g('Building configuration', 'Ρυθμίσεις κτιρίου'))); await forms('configuration', 2);
  });
  await part('wizard: 8 houses with resume after reload', async () => {
    if (k.w < 768) await press(btn(g('Account and display', 'Λογαριασμός και εμφάνιση')));
    await page.locator('select').filter({ has: page.locator('option[value=company]') }).first().selectOption('company'); await signIn('coadmin');
    await tab(g('Company admin', /Διαχείριση εταιρείας/), 'more');
    const box = page.locator('details').filter({ has: page.locator('.wizard') }); await box.locator('summary').first().click();
    await look('wizard-1');
    await press(box.getByRole('button', { name: g('Next', 'Επόμενο'), exact: true })); await box.getByText(/A1 … A8/).waitFor(); await look('wizard-2');
    await press(box.getByRole('button', { name: g('Review', 'Έλεγχος'), exact: true }));
    if (await box.locator('tbody tr').count() !== 8) throw new Error('not 8 rows');
    await look('wizard-3');
    const f = page.locator('form[aria-labelledby=h-nb] input'); const v = ['house-eight', 'Synthetic houses', 'Test Street', '12', '10431', 'Athens']; for (let i = 0; i < v.length; i++) await f.nth(i).fill(v[i]);
    await box.locator('.actions button').nth(1).click(); await page.locator('.okmsg').first().waitFor();
    if (!(await page.locator('table').first().innerText()).includes('house-eight')) throw new Error('building not listed');
  });
  await part('keyboard focus', async () => { await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); const o = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return document.activeElement !== document.body && (s.outlineStyle !== 'none' || s.boxShadow !== 'none'); }); if (!o) throw new Error('no visible focus'); });
  add('no console errors', errors.length === 0, errors.join(' | '));
  await ctx.close();
}
(async () => {
  const browser = await chromium.launch();
  const todo = cases.map((c) => ({ ...c })).filter((c) => !process.argv[2] || c.n.includes(process.argv[2]));
  await Promise.all([0, 1, 2, 3].map(async () => { for (let k = todo.shift(); k; k = todo.shift()) await run(browser, k); }));
  await browser.close();
  results.sort((a, b) => a.name.localeCompare(b.name));
  if (!process.argv[2]) fs.writeFileSync(path.join(__dirname, '..', 'docs', 'ORDER5_BROWSER_RESULTS.json'), JSON.stringify({ date: new Date().toISOString().slice(0, 10), results }, null, 1) + '\n');
  const bad = results.filter((r) => !r.ok);
  console.log(`${results.length - bad.length}/${results.length} passed`); bad.forEach((r) => console.log('FAIL', r.name, '|', r.detail));
  process.exit(bad.length ? 1 : 0);
})();
