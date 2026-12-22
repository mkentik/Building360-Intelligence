// Finds the button of a screen. Phones have five groups at the bottom and the screens of the open group at the top of the page.
// English only. Returns a locator with count 0 when the screen is not offered to the signed-in person.
const GROUP = { Home: 'Home', Bills: 'Finances', Payments: 'Finances', Reserves: 'Finances', Reports: 'Finances', Structure: 'Property', Setup: 'Property', Maintenance: 'Property', Quotes: 'Property', Energy: 'Property', Documents: 'Property', Community: 'Tasks', Assemblies: 'Tasks', 'Manager rotation': 'Tasks', Insights: 'More', More: 'More' };
module.exports = async function screenButton(page, name) {
  const main = page.getByRole('navigation', { name: 'Main navigation' });
  if (!(await page.locator('.nav-phone').count()) || name === 'Home') return main.getByRole('button', { name, exact: true });
  await main.getByRole('button', { name: GROUP[name], exact: true }).click();
  return page.locator('nav.screens').getByRole('button', { name: name === 'More' ? 'Settings and tools' : name, exact: true });
};
