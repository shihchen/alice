import type { Locator, Page } from 'playwright';
import { allowed, snippet, text } from './registry.js';
import { gone, list, ms, need, pageOf, shows, sleep, squeeze, until, word } from './page.js';
import { clearDialogs } from './hero.js';

type Args = Record<string, unknown>;
type Point = { x: number; y: number };

const optional = (args: Args, key: string): string => (typeof args[key] === 'string' || typeof args[key] === 'number' ? String(args[key]) : '');

// Hero's XPath texts sit in double quotes, so a value with a double quote would end the text early.
function q(value: string): string {
  if (value.includes('"')) throw new Error(`the value ${value} holds a double quote, which Hero's page search cannot take`);
  return `"${value}"`;
}

// ScheduleModule.cs IgnoreCurrentTimeIndicatorForPointerEventsAsync: the live "now" line lies across the grid and swallows a click or a drop.
async function noHitOnNowLine(page: Page): Promise<void> {
  await page.evaluate(() => {
    const id = 'alice-currenttime-nohit';
    if (document.getElementById(id)) return;
    const style = document.createElement('style');
    style.id = id;
    style.textContent = '.currentTime { pointer-events: none !important; }';
    document.head.appendChild(style);
  });
}

// Hero's toast shows for a few seconds, so a later step can miss one that a press raised. The page keeps each toast text with its time.
async function watchToasts(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { aliceToasts?: { text: string; at: number }[] };
    if (w.aliceToasts) return;
    const seen: { text: string; at: number }[] = [];
    w.aliceToasts = seen;
    const shown = new WeakMap<Element, { text: string; opacity: number }>();
    const opacityOf = (node: Element): number => {
      let opacity = 1;
      for (let el: Element | null = node; el && el !== document.body; el = el.parentElement) opacity *= Number(getComputedStyle(el).opacity);
      return opacity;
    };
    const read = () => {
      for (const node of Array.from(document.querySelectorAll('div[dojoattachpoint*="clipNode"]'))) {
        const words = ((node as HTMLElement).innerText || '').trim();
        const opacity = words !== '' && (node as HTMLElement).offsetParent !== null ? opacityOf(node) : 0;
        const before = shown.get(node);
        // A fade only lowers the opacity, so a toast counts once; the same words count again when Hero raises the toast back up.
        if (opacity > 0 && (!before || before.text !== words || opacity > before.opacity + 0.3)) seen.push({ text: words, at: Date.now() });
        if (opacity > 0) shown.set(node, { text: words, opacity });
        else shown.delete(node);
      }
    };
    new MutationObserver(read).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', 'class'] });
    read();
  });
}

// ScheduleModule.cs OperatoryLocator
const column = (page: Page, operatory: string): Locator =>
  page.locator(`//*[contains(@class,'scheduleColumn') and .//*[contains(@class,'scheduleColumnName') and contains(normalize-space(text()),${q(operatory)})]]`);

// ScheduleModule.cs PatientAppointmentLocator: operatory and patient name a card, where operatory and time name only a slot.
const cards = (page: Page, operatory: string, patient: string): Locator =>
  column(page, operatory).locator(`xpath=.//*[@class='apptBorder' and .//*[contains(@class,'patientDisplayName') and contains(normalize-space(.),${q(patient)})]]`);
const card = (page: Page, operatory: string, patient: string): Locator => cards(page, operatory, patient).first();

// Hero writes a time block as 9:00, never 09:00 (ScheduleModule.cs GetScheduleCoordinatesAsync, "H:mm").
function clock(value: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`"${value}" is not a time; write hours and minutes as 14:30`);
  return `${Number(m[1])}:${m[2]}`;
}

async function centre(locator: Locator, what: string): Promise<Point> {
  const box = await locator.first().boundingBox();
  if (!box) throw new Error(`Hero's schedule shows no ${what}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// ScheduleModule.cs GetScheduleCoordinatesAsync
async function slot(page: Page, operatory: string, time: string): Promise<Point> {
  await noHitOnNowLine(page);
  const block = page.locator(`//*[@time='${clock(time)}']`).first();
  await need(block, 15_000, `Hero's schedule shows no ${clock(time)} time block`);
  await need(column(page, operatory), 15_000, `Hero's schedule shows no operatory named ${operatory}`);
  const across = await centre(column(page, operatory), `operatory ${operatory}`);
  const down = await centre(block, `${clock(time)} time block`);
  // Hero's grid has its own scroller, and a browser scroll parts the time labels from the columns, so the time has to be on the screen already.
  const height = page.viewportSize()?.height ?? (await page.evaluate(() => window.innerHeight));
  if (down.y < 0 || down.y > height) throw new Error(`${clock(time)} is outside the hours that the window shows for ${operatory}; pick a time that the schedule shows without scrolling`);
  return { x: across.x, y: down.y };
}

// PomBase.cs DragElementToCoordinatesAsync: across first, a pause, then down, because Hero's grid misses a diagonal drag.
async function drag(page: Page, from: Point, to: Point): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, from.y, { steps: 50 });
  await sleep(700);
  await page.mouse.move(to.x, to.y, { steps: 50 });
  await sleep(200);
  await page.mouse.up();
}

// ConfirmSaveAnywayDialog.cs
const saveAnywayButton = (page: Page): Locator =>
  page.locator(`//div[contains(@id, 'curve_widgets_Confirmation')]`).last().locator(`xpath=.//*[normalize-space(text())='Save Anyway']`).first();

// A drop that Hero took leaves one more card in the target column or a Save Anyway question.
async function dropped(page: Page, target: Locator, before: number, what: string): Promise<void> {
  const cards = target.locator(`xpath=.//*[@class='apptBorder']`);
  const landed = await until(async () => (await cards.count()) > before || (await saveAnywayButton(page).isVisible()), (v) => v, 10_000);
  if (!landed.ok) throw new Error(`${what} left no new appointment and no Save Anyway question`);
}

// EditAppointmentDialog.cs GetStaticDialogLocator
const editDialog = (page: Page): Locator =>
  page.locator(`//*[contains(concat(' ', @class, ' '), ' curveCalendarEventDialog ') and not(contains(@style, 'visibility: hidden')) and not(contains(@style, 'display: none'))]`).last();

// ItemSelectPopupDialog.cs EnsurePopupOpenAsync: the open menu is the last shown child of popupHolder.
const menu = (page: Page): Locator => page.locator(`//*[@id='popupHolder']/*[not(contains(@style, 'visibility: hidden'))]`).last();
const menuLabels = (page: Page): Locator => menu(page).locator(`xpath=.//*[contains(@class, "dijitMenuItemLabel")]`);

async function openMenu(page: Page, operatory: string, patient: string, time = ''): Promise<void> {
  const target = await cardAt(page, operatory, patient, time, 30_000);
  await noHitOnNowLine(page);
  await watchToasts(page);
  await target.click({ button: 'right', timeout: 15_000 });
  await need(menuLabels(page), 10_000, `the right-click on ${patient}'s appointment opened no menu`);
}

const twelveHour = (time: string): string => {
  const [hours, minutes] = clock(time).split(':');
  return `${Number(hours) % 12 || 12}:${minutes} ${Number(hours) < 12 ? 'am' : 'pm'}`;
};

// Privacy mode replaces the card's header, times included, so the start is read from the time block beside the card's top edge.
async function startOf(target: Locator): Promise<string> {
  const box = await target.boundingBox();
  if (!box) return '';
  const time = await target.page().evaluate((top) => {
    const block = Array.from(document.querySelectorAll('[time]')).find((el) => {
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.top <= top + 3 && top + 3 < r.bottom;
    });
    return block?.getAttribute('time') ?? '';
  }, box.y);
  return time === '' ? '' : twelveHour(time);
}

// A checked-out appointment stays on the schedule for good, so one operatory can show several cards of one patient; the time names one of them.
async function cardAt(page: Page, operatory: string, patient: string, time: string, timeoutMs: number): Promise<Locator> {
  const all = cards(page, operatory, patient);
  if (time === '') {
    await need(all.first(), timeoutMs, `${operatory} shows no appointment for ${patient}`);
    return all.first();
  }
  const wanted = twelveHour(time);
  const find = async (): Promise<Locator | undefined> => {
    for (const one of await all.all()) if ((await startOf(one)) === wanted) return one;
    return undefined;
  };
  const found = await until(find, (one) => one !== undefined, timeoutMs);
  if (!found.last) throw new Error(`${operatory} shows no appointment for ${patient} at ${wanted}`);
  return found.last;
}

snippet('hero.openScheduleDay', 'Open Hero\'s schedule on one day and close the startup dialogs. with: heroUrl, date (2027-01-31), as. saves: url', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const date = text(args, 'date');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`"${date}" is not a date; write year, month and day as 2027-01-31`);
  const target = `${allowed(text(args, 'heroUrl')).replace(/#.*$/, '').replace(/\/?$/, '/')}#/main/schedule/?date=${date}&showDayView=false`;
  await page.goto(target);
  // ScheduleModule.cs NavigateToAsync: a change of the # part alone leaves Hero on the day it showed, so the page loads again.
  await page.reload();
  const loaded = await page.locator(`//div[@id='calPane']`).first().waitFor({ state: 'attached', timeout: 60_000 }).then(() => true, () => false);
  if (!loaded) throw new Error('Hero did not show its schedule within 60 seconds');
  const columns = await until(() => page.locator(`//*[contains(@class,'scheduleColumn')]`).count(), (n) => n > 2, 60_000);
  if (!columns.ok) throw new Error(`Hero's schedule shows ${columns.last} column(s); a loaded schedule shows at least 3`);
  await clearDialogs(page, 1_000);
  return { value: { url: page.url() } };
});

snippet('hero.changeClinic', 'Choose another clinic in the clinic menu of Hero\'s header. with: clinic, as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const clinic = text(args, 'clinic');
  await page.locator(`//*[contains(@class,"logged-in-button")]//*[contains(@aria-hidden, "true") and text()="arrow_drop_down"]`).first().click(); // HeroAppBasePage.cs ClinicSelectorIconLocator
  await page.getByRole('menuitem', { name: clinic }).first().click(); // ClinicSelectCdkMenuDialog.cs
  await sleep(1_500);
  const header = await until(async () => squeeze(await page.locator('.logged-in-button .clinic-name').first().innerText().catch(() => '')), (words) => words === clinic, 30_000);
  if (!header.ok) throw new Error(`Hero's header shows ${header.last || 'no clinic'} after the change to ${clinic}`);
  // The schedule redraws its operatories for the clinic; another page, such as Billing, has none to wait for.
  if (!page.url().includes('/schedule')) return;
  const columns = await until(() => page.locator(`//*[contains(@class,'scheduleColumn')]`).count(), (n) => n > 0, 30_000);
  if (!columns.ok) throw new Error(`Hero showed no schedule column after the change to ${clinic}`);
});

snippet('hero.searchPatient', 'Type a name into the patient search of Hero\'s side panel and open the first result. with: name, as. saves: shown (the name the side panel then shows)', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const name = text(args, 'name');
  const box = page.locator(`//*[@id='patientSearchBox']//input`).first(); // Sidekick.cs XpathForPatientSearch
  await need(box, 30_000, 'Hero shows no patient search box');
  await box.click();
  await box.fill('');
  // Hero searches on key presses, so a value that is set in one go lists nothing.
  await box.pressSequentially(name, { delay: 40 });
  const results = page.locator(`//*[@id='patientSearchBox']//*[@dojoattachpoint='results' and not(contains(@style, 'none'))]`); // PatientSearchDialog.cs XpathForDialog
  const result = results.locator(`xpath=.//*[@class='resultItems']//*[@class='item' and contains(normalize-space(.),${q(name)})]`).first(); // PatientSearchDialog.cs XpathForNthPatientResult
  await need(result, 30_000, `the patient search lists no ${name}`);
  await result.click();
  if (!(await gone(results, 15_000))) throw new Error(`the patient search stayed open after the press on ${name}`);
  await sleep(1_500);
  // In privacy mode the side panel shows a stand-in name, so the name on the screen proves nothing about the patient.
  const shown = squeeze(await page.locator(`//*[contains(@id, 'curve_HouseholdDropDownSelect')]//*[@dojoattachpoint='currentSelection']`).first().innerText().catch(() => '')); // Sidekick.cs XpathForActivePatient
  return { value: { shown } };
});

snippet('hero.waitForAppointment', 'Wait until one operatory shows, or no longer shows, a patient\'s appointment. with: operatory, patient, state (shown or gone), time (14:30; names the card that starts then, for an operatory that shows several of them), as, timeoutMs (30000). saves: start (the start time on the card)', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const operatory = text(args, 'operatory');
  const patient = text(args, 'patient');
  const state = optional(args, 'state') || 'shown';
  if (state !== 'shown' && state !== 'gone') throw new Error('"state" is shown or gone');
  const time = optional(args, 'time');
  if (state === 'gone') {
    // A schedule without the operatory shows no card either, and says nothing about the appointment.
    await need(column(page, operatory), ms(args, 30_000), `Hero's schedule shows no operatory ${operatory}`);
    const left = async (): Promise<boolean> => {
      for (const one of await cards(page, operatory, patient).all()) if (time === '' || (await startOf(one)) === twelveHour(time)) return true;
      return false;
    };
    if (!(await until(left, (still) => !still, ms(args, 30_000))).ok) throw new Error(`${operatory} still shows an appointment for ${patient}${time === '' ? '' : ` at ${twelveHour(time)}`}`);
    return { value: { start: '' } };
  }
  return { value: { start: await startOf(await cardAt(page, operatory, patient, time, ms(args, 30_000))) } };
});

snippet('hero.readAppointmentMenu', 'Right-click a patient\'s appointment, read the menu and close the menu. with: operatory, patient, time (14:30; names one card of several), only (a list; the step fails when the menu offers other items), as. saves: items, disabled (lists), count', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await openMenu(page, text(args, 'operatory'), text(args, 'patient'), optional(args, 'time'));
  const items = (await menuLabels(page).allInnerTexts()).map(squeeze).filter(Boolean);
  const disabled = (await menu(page).locator(`xpath=.//*[contains(@class, "dijitMenuItemDisabled")]//*[contains(@class, "dijitMenuItemLabel")]`).allInnerTexts()).map(squeeze).filter(Boolean);
  await page.keyboard.press('Escape');
  await page.locator(`//*[contains(@time,':')]`).first().click().catch(() => undefined); // ScheduleModule.cs CloseAppointmentMenuAsync
  if (args.only !== undefined) {
    const only = list(args, 'only');
    if (items.length !== only.length || only.some((item) => !items.includes(item))) throw new Error(`the appointment menu offers ${items.join(', ')}; the step wants only ${only.join(', ')}`);
  }
  return { value: { items, disabled, count: items.length } };
});

snippet('hero.pressAppointmentMenu', 'Right-click a patient\'s appointment and press one menu item, such as Edit, Confirmed, Missed, Cancel, Delete, Check In, Check Out or "Hide on scheduler". with: operatory, patient, time (14:30; names one card of several), item, as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const item = text(args, 'item');
  await openMenu(page, text(args, 'operatory'), text(args, 'patient'), optional(args, 'time'));
  const label = menu(page).locator(`xpath=.//*[contains(@class, "dijitMenuItemLabel") and normalize-space(text())=${q(item)}]`).first(); // ItemSelectPopupDialog.cs BuildCompleteItemXPath
  if (!(await shows(label, 5_000))) {
    const offered = (await menuLabels(page).allInnerTexts()).map(squeeze).filter(Boolean).join(', ');
    throw new Error(`the appointment menu offers no "${item}"; the menu offers ${offered}`);
  }
  if ((await menu(page).locator(`xpath=.//*[contains(@class, "dijitMenuItemDisabled")]//*[contains(@class, "dijitMenuItemLabel") and normalize-space(text())=${q(item)}]`).count()) > 0) throw new Error(`the appointment menu shows "${item}" greyed out`);
  await label.click();
});

snippet('hero.setAppointmentProvider', 'Choose the provider in the open appointment dialog. with: provider (the name as the picker lists it), as. saves: shown', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const provider = text(args, 'provider');
  const dialog = editDialog(page);
  await need(dialog, 30_000, 'Hero shows no open appointment dialog');
  const picker = dialog.locator(`xpath=.//*[@dojoattachpoint='providerSelectContainer']`).first(); // EditAppointmentDialog.cs ProviderSelectLocator
  await picker.click();
  const choice = page.locator(`//*[contains(@class, "dropDownSelectContainer")]//*[contains(@class, "selectableItem") and contains(@class, "block")]//*[normalize-space(text())=${q(provider)}]`).last(); // ItemSelectDialog.cs XpathForDropdownItem
  await need(choice, 15_000, `the provider picker lists no ${provider}`);
  await choice.click();
  const shown = await until(async () => squeeze(await picker.innerText().catch(() => '')), (v) => v.includes(provider), 15_000);
  if (!shown.ok) throw new Error(`the appointment dialog shows the provider "${shown.last}" after ${provider} was chosen`);
  return { value: { shown: shown.last } };
});

snippet('hero.addAppointmentLineItem', 'Add one procedure to the open appointment dialog by its code. with: procedure (a code such as D0120), as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const code = word(args, 'procedure');
  const dialog = editDialog(page);
  await need(dialog, 30_000, 'Hero shows no open appointment dialog');
  await page.locator(`//*[contains(normalize-space(text()),'New Line Item')]`).last().click(); // AppointmentLineItemContainer.cs NewLineItemLocator
  const search = page.locator(`//input[@placeholder='Search']`).last(); // LineItemDialog.cs SelectItemAsync
  await need(search, 15_000, 'the New Line Item press opened no search field');
  await search.fill(code);
  await search.press('Tab');
  const found = page.locator(`//div[contains(@dojoattachpoint,'selectableItemNode') and .//*[contains(text(),${q(code)})]]`).first();
  await need(found, 15_000, `the line item search lists no ${code}`);
  await found.click();
  await sleep(500);
  // LineItemDialog.cs ClickOffElement: a click on the bottom edge of the appointment dialog closes the picker.
  const box = await dialog.boundingBox();
  if (box) await page.mouse.click(box.x + box.width / 2, box.y + box.height - 5);
  await need(dialog.locator(`xpath=.//*[contains(normalize-space(.),${q(code)})]`).first(), 15_000, `the appointment dialog lists no ${code} after the choice`);
});

snippet('hero.saveAppointment', 'Press "Update appointment" or "Create appointment" in the open appointment dialog, answer "save anyway" when Hero asks, and wait until the dialog closes. with: button (update or create), as. saves: savedAnyway', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const button = optional(args, 'button') || 'update';
  if (button !== 'update' && button !== 'create') throw new Error('"button" is update or create');
  await watchToasts(page);
  const dialog = editDialog(page);
  await need(dialog, 30_000, 'Hero shows no open appointment dialog');
  const press = button === 'update'
    ? dialog.locator(`xpath=.//*[@dojoattachpoint='okButton' and contains(text(),'Update appointment')]`) // EditAppointmentDialog.cs UpdateAppointmentLocator
    : dialog.locator(`xpath=.//*[contains(text(),'Create appointment')]`); // EditAppointmentDialog.cs CreateLocator
  await press.first().click();
  // EditAppointmentDialog.cs ConfirmSaveAnywayIfPresentAsync: a provider who does not work at the clinic brings an inline warning, and the save waits for the answer.
  const anyway = dialog.locator(`xpath=.//*[contains(concat(' ', normalize-space(@class), ' '), ' curveCalendarEventDialogButton ') and contains(normalize-space(.),'save anyway')]`).first();
  const savedAnyway = await shows(anyway, 3_000);
  if (savedAnyway) await anyway.click();
  if (!(await gone(dialog, 30_000))) {
    const problem = squeeze(await dialog.locator(`xpath=.//*[@class='errorMessageContainer']`).first().innerText().catch(() => ''));
    throw new Error(`the appointment dialog stayed open after the ${button} press${problem ? `: ${problem}` : ''}`);
  }
  return { value: { savedAnyway } };
});

snippet('hero.saveAnyway', 'Press "Save Anyway" when Hero asks after a drag on the schedule; the step passes when Hero asks nothing. with: as, timeoutMs (3000). saves: pressed, message', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await watchToasts(page);
  const dialog = page.locator(`//div[contains(@id, 'curve_widgets_Confirmation')]`).last();
  const button = saveAnywayButton(page);
  if (!(await shows(button, ms(args, 3_000)))) return { value: { pressed: false, message: '' } };
  const message = squeeze(await dialog.locator(`xpath=.//*[@dojoattachpoint='explanationNode']`).first().innerText().catch(() => ''));
  await button.click();
  await gone(button, 15_000);
  return { value: { pressed: true, message } };
});

snippet('hero.waitForToast', 'Wait until Hero shows a toast with a text, such as Saved or Deleted; a toast that an earlier step of this page raised counts once. with: text, as, timeoutMs (30000). saves: text', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const wanted = text(args, 'text');
  await watchToasts(page);
  // HeroAppBasePage.cs IsToasterVisibleAsync reads the toast on the screen; the kept list also holds one that has faded.
  const take = () => page.evaluate((t) => {
    const seen = (window as unknown as { aliceToasts: { text: string; at: number }[] }).aliceToasts;
    const at = seen.findIndex((toast) => toast.text.split('\n').some((line) => line.trim() === t));
    if (at < 0) return false;
    seen.splice(0, at + 1);
    return true;
  }, wanted);
  const got = await until(take, (found) => found, ms(args, 30_000));
  if (!got.ok) {
    const others = await page.evaluate(() => (window as unknown as { aliceToasts: { text: string }[] }).aliceToasts.map((t) => t.text).join(' | '));
    throw new Error(`Hero showed no "${wanted}" toast${others ? `; Hero showed ${others}` : ''}`);
  }
  return { value: { text: wanted } };
});

snippet('hero.confirmYes', 'Press Yes in the question that Hero asks, such as after Delete. with: as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await watchToasts(page);
  const yes = page.locator(`//*[contains(@class,'curveConfirmDialog')]//*[normalize-space(text())='Yes']`).last(); // YesOrNoConfirmDialogStaticXpath.cs, PomDialogBase.cs ClickYesAsync
  await need(yes, 15_000, 'Hero asked no yes or no question');
  await yes.click();
});

snippet('hero.cancelThisAppointment', 'Press "Cancel This Appointment" in the dialog that the Cancel menu item opens. with: as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await watchToasts(page);
  const button = page.locator(`//*[contains(@class, 'curveCancelAppointmentDialogButton') and .//*[normalize-space(text())='Cancel This Appointment']]`).last(); // CancelledAppointmentWithConfirmation.cs
  await need(button, 15_000, 'Hero opened no cancel dialog');
  await button.click();
});

snippet('hero.moveAppointment', 'Drag a patient\'s appointment to another operatory and time on the day that the schedule shows. with: operatory, patient, toOperatory, toTime (14:30), as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const header = card(page, text(args, 'operatory'), text(args, 'patient')).locator(`xpath=.//*[@dojoattachpoint='header']`).first(); // ScheduleModule.cs MovePatientAppointmentAsync
  await need(header, 30_000, `${text(args, 'operatory')} shows no appointment for ${text(args, 'patient')}`);
  const to = await slot(page, text(args, 'toOperatory'), text(args, 'toTime'));
  const target = column(page, text(args, 'toOperatory'));
  const before = await target.locator(`xpath=.//*[@class='apptBorder']`).count();
  await drag(page, await centre(header, 'appointment header'), to);
  await dropped(page, target, before, `the drag to ${text(args, 'toOperatory')}`);
});

snippet('hero.showScheduleView', 'Switch Hero\'s schedule between the Day view and the Week view. with: view (Day or Week), as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const view = text(args, 'view');
  if (view !== 'Day' && view !== 'Week') throw new Error('"view" is Day or Week');
  await page.locator(`//span[contains(@class,'tabLabel') and contains(text(),'${view}')]`).first().click(); // ScheduleModule.cs ClickWeekAsync, ClickDayAsync
  await sleep(1_500);
});

snippet('hero.nextScheduleDay', 'Press the right arrow of Hero\'s schedule, which shows the next day or week. with: as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await page.locator(`//div[@dojoattachpoint='rightArrow']`).first().click(); // ScheduleModule.cs ClickRightNavigationArrowAsync
  await sleep(1_500);
});

snippet('hero.moveAppointmentInWeek', 'In the Week view, drag the first appointment of one operatory on one day to an operatory on another day. with: operatory, date, toOperatory, toDate (2027-01-31), toTime (14:30), as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  // ScheduleModule.cs MoveAppointmentOnWeekAsync: the Week view repeats each operatory under a day header.
  const dayColumn = (date: string, operatory: string): Locator =>
    page.locator(`(//*[@class='header clickable' and ./span[contains(text(),${q(date)})]]/following-sibling::div[contains(@class,'scheduleColumn') and .//*[contains(text(),${q(operatory)})]])[1]`);
  const from = dayColumn(text(args, 'date'), text(args, 'operatory'));
  const to = dayColumn(text(args, 'toDate'), text(args, 'toOperatory'));
  await need(from, 30_000, `the Week view shows no ${text(args, 'operatory')} column on ${text(args, 'date')}`);
  await need(to, 30_000, `the Week view shows no ${text(args, 'toOperatory')} column on ${text(args, 'toDate')}`);
  const header = from.locator(`xpath=.//*[@class='apptHeader']`).first();
  await need(header, 15_000, `${text(args, 'operatory')} shows no appointment on ${text(args, 'date')}`);
  await noHitOnNowLine(page);
  const block = page.locator(`//*[@time='${clock(text(args, 'toTime'))}']`).first();
  const target = { x: (await centre(to, 'target column')).x, y: (await centre(block, 'time block')).y };
  const before = await to.locator(`xpath=.//*[@class='apptBorder']`).count();
  await drag(page, await centre(header, 'appointment header'), target);
  await dropped(page, to, before, `the Week view drag to ${text(args, 'toOperatory')} on ${text(args, 'toDate')}`);
});

snippet('hero.dragNewAppointment', 'Drag across empty time blocks of one operatory, which opens the dialog for a new appointment. with: operatory, from (14:00), to (14:45), as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const operatory = text(args, 'operatory');
  // ScheduleModule.cs CreateAppointmentAsync: a push update can swallow the drag, and nothing exists then, so a second drag is safe.
  for (let attempt = 1; attempt <= 2; attempt++) {
    const start = await slot(page, operatory, text(args, 'from'));
    const end = await slot(page, operatory, text(args, 'to'));
    await drag(page, start, end);
    if (await shows(editDialog(page), 5_000)) return;
  }
  throw new Error(`two drags in ${operatory} opened no appointment dialog`);
});

snippet('hero.openSidePanelSection', 'Expand one section of Hero\'s side panel, such as Recare or Charting. with: section, as. saves: opened (false when the section was open already)', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const section = text(args, 'section');
  const title = page.locator(`//*[@dojoattachpoint='titleNode' and normalize-space(text())=${q(section)}]`).first(); // Sidekick.cs XpathForLink
  await need(title, 30_000, `Hero's side panel shows no ${section} section`);
  const closed = title.locator(`xpath=ancestor::*[contains(@class,'dijitClosed')][1]//*[@class='arrowBox']`).first(); // Sidekick.cs XpathForSidekickExpandArrow
  if (!(await closed.isVisible())) return { value: { opened: false } };
  await closed.click();
  await sleep(1_000);
  return { value: { opened: true } };
});

snippet('hero.dragRecareToSchedule', 'Drag a recare from the side panel\'s Recare section onto the schedule, which books the recare appointment. with: recare (the recare\'s name), operatory, time (14:30), as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const recare = text(args, 'recare');
  const bubble = page.locator(`//*[contains(@class, 'recare-detail-header-container') and contains(normalize-space(.),${q(recare)})]`).first(); // RecareSection XpathForRecareBubbles
  await need(bubble, 30_000, `the Recare section shows no ${recare}`);
  await bubble.scrollIntoViewIfNeeded();
  const to = await slot(page, text(args, 'operatory'), text(args, 'time'));
  const target = column(page, text(args, 'operatory'));
  const before = await target.locator(`xpath=.//*[@class='apptBorder']`).count();
  await drag(page, await centre(bubble, 'recare'), to);
  await dropped(page, target, before, `the drag of ${recare} to ${text(args, 'operatory')}`);
});

// "rgb(1, 2, 3)", "rgba(1, 2, 3, 1)" and "#010203" name one colour.
function rgb(value: string): string {
  const hex = /^#?([0-9a-f]{6})$/i.exec(value.trim());
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).join(',');
  const parts = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(value);
  if (!parts) throw new Error(`"${value}" is not a colour; write #8B008B or rgb(139, 0, 139)`);
  return parts.slice(1, 4).map(Number).join(',');
}

snippet('hero.readAppointmentStatusColor', 'Read the colour of the status mark on a patient\'s appointment. with: operatory, patient, color (the step fails on another colour; #8B008B or rgb(139, 0, 139)), as. saves: color', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const mark = card(page, text(args, 'operatory'), text(args, 'patient')).locator(`xpath=.//*[@class='apptStatus']`).first(); // ScheduleModule.cs GetPatientAppointmentStatusColorAsync
  await need(mark, 30_000, `${text(args, 'operatory')} shows no status mark for ${text(args, 'patient')}`);
  const wanted = optional(args, 'color');
  const read = () => mark.evaluate((el) => window.getComputedStyle(el).backgroundColor);
  // The mark fades from the old colour to the new one, so the step waits for the wanted colour.
  const got = await until(read, (v) => wanted === '' || rgb(v) === rgb(wanted), wanted === '' ? 0 : 10_000);
  if (!got.ok) throw new Error(`the status mark is ${got.last}; the step wants ${wanted}`);
  return { value: { color: got.last } };
});
