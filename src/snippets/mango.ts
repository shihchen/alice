import type { Locator, Page } from 'playwright';
import { snippet, text } from './registry.js';
import { exactly, gone, list, ms, need, pageOf, shows, sleep, squeeze, until, word } from './page.js';

const dialogOf = (page: Page): Locator => page.locator('call-settings-dialog'); // MangoCallSettingsDialog.cs RootLocator
const menuOf = (page: Page): Locator => page.locator('div.mat-menu-panel'); // MangoPhoneButton.cs MenuLocator
const SETTINGS = 'Mango Voice Call Settings...';

const FIELDS: Record<string, string> = { home: 'home_phone[number]', work: 'work_phone[number]', cell: 'cell_phone[number]' };

// Exact match on the number cell: the C# RowFor matches any row that holds the digits, so 101 also finds 1010.
const rowOf = (page: Page, extension: string): Locator =>
  dialogOf(page).locator('mat-row').filter({ has: page.locator('mat-cell.cdk-column-extensionNumber', { hasText: exactly(extension) }) });

async function buttonBeside(page: Page, args: Record<string, unknown>): Promise<Locator> {
  const field = text(args, 'field');
  if (!(field in FIELDS)) throw new Error(`"field" must be home, work or cell; the step says "${field}"`);
  const number = page.locator(`//div[@id='profileContainer']//span[@name='${FIELDS[field]}']`); // ProfileModule.cs XpathForWorkNumber and its neighbours
  const button = number.locator('xpath=..').locator('mango-voice-phone-button button').first(); // MangoPhoneButton.cs ButtonBeside
  await need(button, 30_000, `Hero drew no Mango phone button beside the ${field} number within 30 seconds`);
  return button;
}

snippet('mango.openCallSettings', 'Open "Mango Voice Call Settings" from the clinic menu in Hero\'s header. with: as. saves: extensions (the numbers the dialog lists). unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await page.locator('logged-in-clinic-selector button.logged-in-button').first().click({ timeout: 60_000 }); // LoggedInClinicSelector.cs OpenAsync
  const item = menuOf(page).locator('button.mat-menu-item', { hasText: SETTINGS }).first(); // LoggedInClinicSelector.cs MangoCallSettingsItemLocator
  if (!(await shows(item, 10_000))) {
    const offered = (await menuOf(page).locator('button.mat-menu-item').allInnerTexts()).map(squeeze).join(', ');
    throw new Error(`the clinic menu offers no "${SETTINGS}"; it offers: ${offered || 'nothing'}`);
  }
  await item.click();
  await need(dialogOf(page), 15_000, 'the call settings dialog did not open within 15 seconds');
  const cells = dialogOf(page).locator('mat-cell.cdk-column-extensionNumber'); // MangoCallSettingsDialog.cs ExtensionNumberCellsLocator
  await shows(cells, 10_000);
  return { value: { extensions: (await cells.allInnerTexts()).map((t) => t.trim()) } };
});

snippet('mango.tickExtension', 'Tick or untick one extension in the open call settings dialog. with: extension, ticked (true), as. saves: changed. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const extension = word(args, 'extension');
  const wanted = args.ticked === undefined ? true : String(args.ticked) === 'true';
  await need(dialogOf(page), 5_000, 'the call settings dialog is not open');
  const row = rowOf(page, extension);
  if (!(await shows(row, 10_000))) {
    const offered = (await dialogOf(page).locator('mat-cell.cdk-column-extensionNumber').allInnerTexts()).map((t) => t.trim()).join(', ');
    throw new Error(`the call settings dialog lists no extension ${extension}; it lists: ${offered || 'nothing'}`);
  }
  // The checked property, because Material's native checkbox mirrors its state in no attribute.
  const ticked = () => row.first().locator('mat-checkbox input').first().isChecked(); // MangoCallSettingsDialog.cs IsExtensionSelectedAsync
  if ((await ticked()) === wanted) return { value: { changed: false } };
  // The label is the only part of the checkbox that takes a click.
  await row.first().locator('mat-checkbox').first().locator('label').click(); // MangoCallSettingsDialog.cs SelectExtensionAsync
  const settled = await until(ticked, (v) => v === wanted, 10_000);
  if (!settled.ok) throw new Error(`extension ${extension} stayed ${settled.last ? 'ticked' : 'unticked'} 10 seconds after the click`);
  return { value: { changed: true } };
});

snippet('mango.chooseClinics', 'Choose the clinics in the call settings dialog\'s clinic filter. with: clinics (a list, or "all"), as. saves: extensions (the numbers listed afterwards). unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const clinics = list(args, 'clinics');
  const filter = dialogOf(page).locator('mat-form-field.clinic-filter'); // MangoCallSettingsDialog.cs ClinicFilterLocator
  await need(filter, 10_000, 'the call settings dialog shows no clinic filter');
  await filter.locator('div.mat-select-trigger').click();
  const panel = page.locator('div.mat-select-panel'); // MangoCallSettingsDialog.cs OptionPanelLocator
  await need(panel, 5_000, 'the clinic filter did not open');
  // Each click changes which options match, so the first match is looked up again on every pass.
  const clickAll = async (selected: boolean) => {
    const options = panel.locator(`mat-option[aria-selected='${selected}']`);
    for (let i = 0; i < 30 && (await options.count()) > 0; i++) {
      await options.first().click();
      await sleep(250);
    }
  };
  let missing = '';
  if (clinics.length === 1 && clinics[0].toLowerCase() === 'all') await clickAll(false);
  else {
    const names = (await panel.locator('mat-option').allInnerTexts()).map(squeeze);
    missing = clinics.filter((c) => !names.includes(squeeze(c))).join(', ');
    if (missing === '') {
      await clickAll(true);
      for (const clinic of clinics) await panel.locator('mat-option').filter({ hasText: exactly(clinic) }).first().click();
    } else missing = `the clinic filter offers no "${missing}"; it offers: ${names.join(', ')}`;
  }
  await page.keyboard.press('Escape');
  await gone(panel, 5_000);
  // The select's own backdrop outlives the option list and swallows the next click.
  await gone(page.locator('div.cdk-overlay-transparent-backdrop'), 5_000); // MangoCallSettingsDialog.cs SelectBackdropLocator
  if (missing !== '') throw new Error(missing);
  // The table refills from the server after the filter changes, so the list counts once two reads agree.
  const read = async () => (await dialogOf(page).locator('mat-cell.cdk-column-extensionNumber').allInnerTexts()).map((t) => t.trim()).join(',');
  let before = await read();
  await until(async () => {
    await sleep(750);
    const now = await read();
    const same = now === before;
    before = now;
    return same;
  }, (same) => same, 10_000, 0);
  return { value: { extensions: before === '' ? [] : before.split(',') } };
});

snippet('mango.saveCallSettings', 'Press Save in the call settings dialog and wait until the dialog closes. with: as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await dialogOf(page).locator('dialog-content-actions button.mat-raised-button').click({ timeout: 10_000 }); // MangoCallSettingsDialog.cs SaveAsync
  if (!(await gone(dialogOf(page), 15_000))) throw new Error('the call settings dialog stayed open 15 seconds after Save');
});

snippet('mango.cancelCallSettings', 'Close the call settings dialog without saving. with: as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  // Escape and not Cancel: the clinic filter's backdrop can stay over the dialog and swallow the click.
  for (let i = 0; i < 4 && (await dialogOf(page).count()) > 0; i++) {
    await page.keyboard.press('Escape'); // MangoCallSettingsDialog.cs CancelAsync
    await sleep(250);
  }
  if (!(await gone(dialogOf(page), 5_000))) throw new Error('the call settings dialog stayed open after four presses of Escape');
});

snippet('mango.readPhoneButton', 'Open the Mango phone button beside a number on the Hero profile, read its menu and close the menu. with: field (home, work or cell), as. saves: items, awaitingCallSettings. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await (await buttonBeside(page, args)).click();
  await need(menuOf(page), 10_000, 'the Mango phone button opened no menu');
  const items = (await menuOf(page).locator('button.mat-menu-item').allInnerTexts()).map(squeeze); // MangoPhoneButton.cs GetMenuItemsAsync
  await page.keyboard.press('Escape');
  await gone(menuOf(page), 5_000);
  return { value: { items, awaitingCallSettings: items.some((i) => i.includes('Please run call settings')) } };
});

snippet('mango.callFromButton', 'Open the Mango phone button beside a number on the Hero profile and press a menu item, which can place a call. with: field (home, work or cell), item (part of the item\'s text), as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const wanted = word(args, 'item');
  await (await buttonBeside(page, args)).click();
  await need(menuOf(page), 10_000, 'the Mango phone button opened no menu');
  const item = menuOf(page).locator('button.mat-menu-item', { hasText: wanted }).first(); // MangoPhoneButton.cs MatchedMenuItemAsync
  const offered = (await menuOf(page).locator('button.mat-menu-item').allInnerTexts()).map(squeeze).join(', ');
  const problem = (await item.count()) === 0 ? `offers no "${wanted}"` : (await item.isDisabled()) ? `shows "${wanted}" as disabled` : '';
  if (problem !== '') {
    await page.keyboard.press('Escape');
    throw new Error(`the Mango phone button's menu ${problem}; it offers: ${offered}`);
  }
  await item.click();
});

interface PopCall {
  name: string;
  number: string;
  status: string;
  patientLink: boolean;
  tag: string;
}

// One read for every row: a row that closes between two reads would shift the rest onto another call.
const readCalls = (page: Page): Promise<PopCall[]> =>
  page.locator('call-pop-dialog div.call').evaluateAll((rows) =>
    rows.map((row) => {
      const words = (selector: string) => ((row.querySelector(selector) as HTMLElement | null)?.innerText ?? '').split(/\s+/).filter(Boolean);
      return {
        name: words('div.name').filter((w) => w !== 'open_in_new').join(' '),
        number: words('div.number').join('').replace(/\D/g, ''),
        // The cell opens with an icon's name, so its last word is the status.
        status: words('div.status').at(-1) ?? '',
        patientLink: row.querySelector('div.name a') !== null,
        tag: words('div.contact-tag').join(' '),
      };
    }),
  ); // MangoCallPop.cs RowScript and ToCall

snippet('mango.waitForCallPop', 'Wait until Hero\'s Mango call pop lists a call. with: number (digits; any call without it), status (the last word of the call\'s status), as, timeoutMs (30000). saves: name, number, status, patientLink, tag, calls. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const timeout = ms(args, 30_000);
  const number = args.number === undefined ? undefined : word(args, 'number').replace(/\D/g, '');
  const status = args.status === undefined ? undefined : word(args, 'status');
  const match = (c: PopCall) => (number === undefined || c.number === number) && (status === undefined || c.status === status);
  const got = await until(() => readCalls(page), (calls) => calls.some(match), timeout, 500);
  if (!got.ok) throw new Error(`no matching call showed in the Mango call pop within ${timeout / 1000} seconds; the pop lists ${got.last.length === 0 ? 'no call' : `${got.last.length} call(s), status ${got.last.map((c) => c.status).join(', ')}`}`);
  return { value: { ...got.last.find(match)!, calls: got.last.length } };
});

snippet('mango.waitForNoCallPop', 'Wait until Hero\'s Mango call pop is closed or lists no call. with: as, timeoutMs (30000). unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const timeout = ms(args, 30_000);
  const got = await until(() => readCalls(page), (calls) => calls.length === 0, timeout, 500);
  if (!got.ok) throw new Error(`the Mango call pop still lists ${got.last.length} call(s) after ${timeout / 1000} seconds`);
});
