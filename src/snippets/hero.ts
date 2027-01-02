import type { CDPSession, Page } from 'playwright';
import { allowed, snippet, text } from './registry.js';
import { at, exactly, ms, need, pageOf, shows, sleep, squeeze, until, word } from './page.js';
import { submitCredentials } from './sso.js';

const base = (url: string): string => `${allowed(url).replace(/#.*$/, '').replace(/\/?$/, '/')}`;

// HeroAppBasePage.cs HandleAlertDialogsAsync: each dialog can arrive some seconds after the page.
export async function clearDialogs(page: Page, quietMs = 2_000): Promise<string[]> {
  const dialogs = [
    { name: 'announcement', button: page.locator(`//div[@class='_pendo-step-container-size']//button[contains(text(), 'Okay, got it!')]`) }, // PendoAlertDialog.cs
    { name: 'time zone warning', button: page.locator('//span[@class="confirmationText alert" and contains(text(), "Attack of the Zones!")]//ancestor::div[@class="curveDialog"]//div[contains(text(), "OK")]') }, // AttackOfTheZonesDialog.cs
    { name: 'computer warning', button: page.locator('//span[@class="confirmationText alert" and contains(text(), "Heads Up!")]//ancestor::div[@class="curveDialog"]//div[contains(text(), "OK")]') }, // BadOsDialog.cs
  ];
  const closed: string[] = [];
  let quietSince = Date.now();
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && Date.now() - quietSince < quietMs && closed.length < 10) {
    for (const d of dialogs) {
      if (!(await d.button.first().isVisible())) continue;
      if (!(await d.button.first().click({ timeout: 1_000 }).then(() => true, () => false))) continue;
      closed.push(d.name);
      quietSince = Date.now();
    }
    await sleep(200);
  }
  return closed;
}

// ScheduleModule.cs WaitForSchedulerToLoadAsync and HasScheduleLoadedAsync
async function waitForSchedule(page: Page, timeoutMs: number): Promise<void> {
  const loaded = await page.locator(`//div[@id='calPane']`).first().waitFor({ state: 'attached', timeout: timeoutMs }).then(() => true, () => false); // HeroAppBasePage.cs CalendarLocator
  if (!loaded) {
    const words = await page.locator('body').innerText().catch(() => '');
    throw new Error(words.trim() === '' ? 'Hero served a blank main page; its compiled page template is probably empty' : `Hero did not show its schedule within ${timeoutMs / 1000} seconds`);
  }
}

// SelectYourWorkingAtClinicDialog.cs
async function chooseClinic(page: Page, clinic: string): Promise<boolean> {
  const dialog = page.locator(`//h1[@class="dialog-title" and normalize-space(text())="Select your working at clinic"]/ancestor::div[starts-with(@id, 'cdk-overlay-')]`).last();
  if (!(await shows(dialog, 1_000))) return false;
  await dialog.locator('//*[@formcontrolname="selectedClinic"]').click();
  await page.locator('mat-option').filter({ hasText: exactly(clinic) }).first().click();
  await dialog.locator('//*[normalize-space(text())="Confirm"]//parent::button').click();
  await dialog.waitFor({ state: 'hidden', timeout: 15_000 });
  return true;
}

const clocks = new WeakMap<Page, CDPSession>();

// Hero dates a new payment by the browser's clock and its server refuses a date after the practice's own today,
// so a machine east of the practice fails after its midnight unless the window keeps the practice's time.
async function keepPracticeTime(page: Page): Promise<{ timeZone: string; today: string }> {
  const practice = await page.request.get(`${new URL(page.url()).origin}/cheetah/practice`, { headers: { Accept: 'application/json' } }).then((r) => r.json()).catch(() => ({}));
  const timeZone = typeof practice?.ianaTimeZone === 'string' ? practice.ianaTimeZone : '';
  if (timeZone === '') throw new Error('Hero named no time zone for the practice; the window must be signed in to Hero first');
  const offset = () => page.evaluate(() => new Date().getTimezoneOffset());
  const before = await offset();
  const session = clocks.get(page) ?? (await page.context().newCDPSession(page));
  clocks.set(page, session);
  await session.send('Emulation.setTimezoneOverride', { timezoneId: timeZone });
  if ((await offset()) !== before) {
    await page.reload();
    await waitForSchedule(page, 60_000);
    await clearDialogs(page);
  }
  // Read from the window, so the saved date is the date that Hero's own forms will use.
  const today = await page.evaluate(() => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`; });
  return { timeZone, today };
}

snippet('hero.keepPracticeTime', 'Set a signed-in Hero window to the practice\'s time zone, so that Hero dates its forms as the practice does, and read the practice\'s date. Run it after the sign-in of every step file that saves a payment or books a visit today. with: as. saves: timeZone (such as America/Denver), today (such as 2027-01-31; hand it to make.date as "from")', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await waitForSchedule(page, 60_000);
  return { value: await keepPracticeTime(page) };
});

snippet('hero.signIn', 'Open Hero, sign in through Curve Directory, close the startup dialogs and wait for the schedule. with: heroUrl, username, password, clinic (chosen when Hero asks for the working clinic), as. saves: closed (the dialogs closed), choseClinic, alreadySignedIn', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await page.goto(base(text(args, 'heroUrl')));
  // A window that kept its sign-in from an earlier run opens Hero at once, and the sign-in page never shows.
  const opened = await until(async () => ((await at(page, 'login-username-input').isVisible()) ? 'sign-in' : (await page.locator(`//div[@id='calPane']`).count()) > 0 ? 'hero' : ''), (v) => v !== '', 60_000);
  if (opened.last === 'hero') {
    const shownName = squeeze(await page.locator('.user-name').first().innerText({ timeout: 5_000 }).catch(() => ''));
    const staff = await page.request.get(`${new URL(page.url()).origin}/cheetah/staff`, { headers: { Accept: 'application/json' } }).then((r) => r.json()).catch(() => []);
    const wanted = (Array.isArray(staff) ? staff : []).find((row) => row?.username === text(args, 'username'));
    // Hero's header names a person, so the kept sign-in is compared through the staff list; a user outside that list passes unchecked.
    if (wanted && shownName !== '' && shownName !== squeeze(`${wanted.firstName ?? ''} ${wanted.lastName ?? ''}`)) {
      throw new Error(`the window kept a sign-in as ${shownName}, and the step wants ${text(args, 'username')}; run again with --fresh`);
    }
    const closed = await clearDialogs(page);
    const choseClinic = typeof args.clinic === 'string' && args.clinic !== '' ? await chooseClinic(page, args.clinic) : false;
    return { value: { closed, choseClinic, alreadySignedIn: true } };
  }
  await submitCredentials(page, text(args, 'username'), text(args, 'password'));
  const mfa = at(page, 'directory-mfa-page');
  const landed = await until(async () => ((await mfa.isVisible()) ? 'code' : (await page.locator(`//div[@id='calPane']`).count()) > 0 ? 'hero' : ''), (v) => v !== '', 30_000);
  if (landed.last === 'code') throw new Error('Curve Directory asks for a 2-factor code; use sso.signIn, sso.requestEmailCode and sso.enterCode in place of hero.signIn');
  if (landed.last === '') await waitForSchedule(page, 60_000);
  const closed = await clearDialogs(page);
  const choseClinic = typeof args.clinic === 'string' && args.clinic !== '' ? await chooseClinic(page, args.clinic) : false;
  return { value: { closed, choseClinic, alreadySignedIn: false } };
});

snippet('hero.waitForSchedule', 'Wait until Hero shows its schedule with at least three columns. with: as, timeoutMs (60000). saves: columns. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const timeout = ms(args, 60_000);
  const deadline = Date.now() + timeout;
  await waitForSchedule(page, timeout);
  const columns = await until(() => page.locator(`//*[contains(@class,'scheduleColumn')]`).count(), (n) => n > 2, Math.max(0, deadline - Date.now())); // ScheduleModule.cs IsScheduleVisible
  if (!columns.ok) throw new Error(`Hero's schedule shows ${columns.last} column(s) after ${timeout / 1000} seconds; a loaded schedule shows at least 3`);
  return { value: { columns: columns.last } };
});

snippet('hero.closeDialogs', 'Close the announcement and warning dialogs that Hero shows after it loads. with: as. saves: closed. unproven', async (ctx, args) => ({ value: { closed: await clearDialogs(await pageOf(ctx, args)) } }));

snippet('hero.openPhoneAdministration', 'Open Administration, Practice information and the phone page in Hero. with: heroUrl, menuLabel ("Curve Phones" or "Mango Voice"), as. saves: heading. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const label = text(args, 'menuLabel');
  await page.goto(`${base(text(args, 'heroUrl'))}#/main/admin/index`); // AdministrationModule.cs NavigateToAsync
  const menu = page.locator('//administration-menu').first();
  await need(menu, 60_000, 'Hero did not show the Administration menu within 60 seconds');
  await clearDialogs(page, 1_000);
  const body = menu.locator('//searchable-menu-category[.//text() = "Practice information"]//*[contains(@class, "list-body")]').first(); // PracticeInformationSection.cs SectionBodyLocator
  const header = menu.locator(`//*[contains(@class, 'list-title') and text()='Practice information']`).first(); // PracticeInformationSection.cs SectionHeaderLocator
  // Hero can rebuild the menu closed after the click lands, so the click repeats while the section stays closed.
  for (let i = 0; i < 5 && !(await shows(body, i === 0 ? 500 : 3_000)); i++) await header.click({ timeout: 3_000 }).catch(() => undefined);
  const item = body.getByText(label, { exact: true }).first(); // PracticeInformationSection.cs MenuItemLocator
  if (!(await shows(item, 15_000))) {
    const offered = (await body.innerText().catch(() => '')).split('\n').map((l) => l.trim()).filter(Boolean).join(', ');
    throw new Error(`the Practice information menu offers no "${label}"; it offers: ${offered || 'nothing'}`);
  }
  await item.click();
  const heading = page.locator('mango-voice-administration-page div.page-heading h1'); // PhoneAdministrationPage.cs HeadingLocator
  await need(heading, 30_000, 'the phone administration page showed no heading within 30 seconds');
  return { value: { heading: (await heading.first().innerText()).trim() } };
});

snippet('hero.readPhoneAdministration', 'Read what the open phone administration page shows. with: as, timeoutMs (30000, the wait for the extension list). saves: heading, mangoConfiguration, extensionSection, autoReply (true or false each), extensions (a list). unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const root = page.locator('mango-voice-administration-page').first();
  // Every section waits on one module read, so an absence means nothing before the heading shows.
  const heading = root.locator('div.page-heading h1').first();
  await need(heading, 30_000, 'the window does not show the phone administration page');
  const has = async (tag: string) => (await root.locator(tag).count()) > 0;
  const value = {
    heading: (await heading.innerText()).trim(),
    mangoConfiguration: await has('mango-voice-configuration'),
    extensionSection: await has('extension-administration'),
    autoReply: await has('mango-voice-auto-reply'),
    extensions: [] as string[],
  };
  if (value.extensionSection) {
    const cells = root.locator('extension-administration td.list-row-extensionNumber'); // PhoneAdministrationPage.cs GetExtensionNumbersAsync
    await shows(cells, ms(args, 30_000));
    value.extensions = (await cells.allInnerTexts()).map((t) => t.trim());
  }
  return { value, evidenceText: JSON.stringify(value, null, 2) };
});

snippet('hero.openPatientProfile', 'Open a patient profile in Hero. with: heroUrl, patientId, as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const id = word(args, 'patientId');
  if (!/^\d+$/.test(id)) throw new Error('"patientId" must be a number');
  const url = `${base(text(args, 'heroUrl'))}#/main/patient/profile/${id}`;
  // Only the part after # differs between two profiles, so without a fresh load the earlier patient stays on the page.
  if (page.url() !== url) await page.goto('about:blank');
  await page.goto(url); // ProfileModule.cs NavigateToAsync
  await need(page.locator(`//div[@id='profileContainer']`), 30_000, `Hero did not show the profile of patient ${id} within 30 seconds`);
});
