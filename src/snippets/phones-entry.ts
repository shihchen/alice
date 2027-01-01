import type { Locator, Page, Request } from 'playwright';
import { snippet } from './registry.js';
import { at, exactly, gone, ms, need, pageOf, shows } from './page.js';

const menuOf = (page: Page): Locator => page.locator('.app-switcher-button-dropdown'); // CurveAppSwitcher.cs Menu

const tileOf = (page: Page): Locator =>
  menuOf(page).locator('button.app-switcher-button-dropdown-button').filter({ has: page.locator('.app-title', { hasText: exactly('Phones') }) }); // CurveAppSwitcher.cs PhonesTile

async function openSwitcher(page: Page, timeoutMs: number): Promise<void> {
  const button = page.locator('button.switcher-button'); // CurveAppSwitcher.cs SwitcherButton
  await need(button, timeoutMs, `the page shows no app switcher within ${timeoutMs / 1000} seconds`);
  if (!(await menuOf(page).isVisible())) await button.first().click();
  await need(menuOf(page), 5_000, 'the app switcher did not open its menu');
}

async function closeSwitcher(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  if (await gone(menuOf(page), 1_000)) return;
  // Chat's menu ignores Escape while the focus is outside it; the layer behind the menu closes it.
  const backdrop = page.locator('.cdk-overlay-backdrop').last(); // CurveAppSwitcher.cs CloseMenuAsync
  await ((await backdrop.isVisible()) ? backdrop : page.locator('button.switcher-button').first()).click({ timeout: 5_000 });
  await gone(menuOf(page), 5_000);
}

snippet('apps.findPhones', 'Look for the Phones tile in the app switcher of Chat, Patient Engagement, Forms, Insights, Helm or GRO. with: as, timeoutMs (30000). saves: shown. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const timeout = ms(args, 30_000);
  await openSwitcher(page, timeout);
  // A hidden tile stays in the page, so only what is visible counts.
  const shown = await shows(tileOf(page), timeout);
  await closeSwitcher(page);
  return { value: { shown } };
});

snippet('apps.openPhones', 'Press the Phones tile in the app switcher, which opens a new tab. with: as, timeoutMs (30000). saves: url (the first address the tab asks for, without its query). unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const timeout = ms(args, 30_000);
  await openSwitcher(page, timeout);
  await need(tileOf(page), timeout, 'the app switcher shows no Phones tile');
  // The tab can be sent on to a sign-in page, so the tile's own address is the first one that the tab asks for.
  const asked: Request[] = [];
  const record = (r: Request) => {
    if (r.isNavigationRequest() && r.url().startsWith('http')) asked.push(r);
  };
  const isOf = (tab: Page) => (r: Request) => {
    try {
      return r.frame() === tab.mainFrame();
    } catch {
      return false;
    }
  };
  page.context().on('request', record);
  try {
    const [tab] = await Promise.all([page.context().waitForEvent('page', { timeout: 15_000 }), tileOf(page).first().click()]); // CurveAppSwitcher.cs OpenPhonesTileInNewTabAsync
    await tab.waitForLoadState('domcontentloaded', { timeout: 30_000 }).catch(() => undefined);
    return { value: { url: (asked.find(isOf(tab))?.url() ?? tab.url()).replace(/[?#].*$/, '') } };
  } finally {
    page.context().off('request', record);
  }
});

snippet('suntory.findPhonesEntry', 'Look for the Phones entry in Suntory\'s navigation bar and its overflow menu. with: as, timeoutMs (10000). saves: inBar, inMenu, shown. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await need(at(page, 'navigation-bar-app-row'), 30_000, 'Suntory shows no navigation bar'); // SuntoryNavigationBar.cs AppRow
  // An entry that moved into the overflow menu stays in the bar, hidden, so the bar check asks only whether it exists.
  const inBar = await at(page, 'navigation-bar-app-phones-chip').first().waitFor({ state: 'attached', timeout: ms(args, 10_000) }).then(() => true, () => false); // SuntoryNavigationBar.cs PhonesChip
  let inMenu = false;
  const trigger = at(page, 'navigation-bar-overflow-trigger'); // SuntoryNavigationBar.cs OverflowTrigger
  if (await trigger.isVisible()) {
    await trigger.click();
    inMenu = await shows(at(page, 'navigation-bar-overflow-item-phones'), 3_000); // SuntoryNavigationBar.cs PhonesOverflowItem
    await page.keyboard.press('Escape');
  }
  return { value: { inBar, inMenu, shown: inBar || inMenu } };
});
