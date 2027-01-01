import type { Locator, Page } from 'playwright';
import { snippet, text } from './registry.js';
import { answerTo, at, firstShown, gone, ms, need, pageOf, shows, until, word } from './page.js';

// SuntoryPhonePanel.cs and SuntoryCallPopPanel.cs hold each test id below under the same name.
const ID = {
  launcher: 'cph-phone-panel-launcher-icon-button', // Launcher
  panel: 'cph-phone-panel', // Panel
  body: 'cph-phone-panel-body', // Body
  collapse: 'cph-phone-panel-collapse-icon-button', // CollapseButton
  connection: 'cph-phone-panel-connection', // Connection
  destination: 'cph-phone-dialpad-destination', // Destination
  call: 'cph-phone-dialpad-call-icon-button', // CallButton
  card: 'cph-phone-call', // CallCard
  name: 'cph-phone-call-name', // CallName
  duration: 'cph-phone-call-duration', // CallDuration
  hold: 'cph-phone-call-hold', // HoldButton
  mute: 'cph-phone-call-mute', // MuteButton
  heldCall: 'cph-phone-held-call', // HeldRow
  transfer: 'cph-phone-call-transfer', // TransferButton
  transferTo: 'cph-phone-transfer-destination', // TransferDestination
  transferNow: 'cph-phone-transfer-blind', // TransferNowButton
  askFirst: 'cph-phone-transfer-consult', // AskFirstButton
  putThrough: 'cph-phone-consult-complete', // PutThroughButton
  neverMind: 'cph-phone-consult-cancel', // NeverMindButton
  errorChip: 'cph-call-error-chip', // ErrorChip
  errorText: 'cph-call-error-chip-message', // ReadCallErrorChipMessageAsync
  popDecline: 'cph-call-pop-decline-icon-button', // CallPopDecline
} as const;

const firstAttribute = (locator: Locator, name: string): Promise<string | null> =>
  locator.evaluateAll((nodes, n) => nodes.filter((e) => e.getClientRects().length > 0).map((e) => e.getAttribute(n))[0] ?? null, name);

const firstText = async (locator: Locator): Promise<string> => ((await locator.evaluateAll((nodes) => nodes.map((e) => e.textContent ?? '')))[0] ?? '').trim();

async function pressEnabled(locator: Locator, what: string, timeoutMs: number): Promise<void> {
  const state = await until(async () => ((await locator.first().isVisible()) ? ((await locator.first().isEnabled({ timeout: 1_000 }).catch(() => false)) ? 'ready' : 'disabled') : 'not on the page'), (v) => v === 'ready', timeoutMs);
  if (!state.ok) throw new Error(`${what} was ${state.last} after ${timeoutMs / 1000} seconds`);
  await locator.first().click();
}

async function setHold(page: Page, wanted: boolean, timeoutMs: number): Promise<boolean> {
  const hold = at(page, ID.hold);
  await need(hold, 5_000, 'the phone panel shows no Hold button, so no call is up');
  const held = async () => {
    const pressed = await firstAttribute(hold, 'aria-pressed');
    if (pressed === null) throw new Error('the Hold button left the phone panel, so the call ended');
    return pressed === 'true';
  };
  if ((await held()) === wanted) return false;
  await hold.click();
  const got = await until(held, (v) => v === wanted, timeoutMs);
  if (!got.ok) throw new Error(`the Hold button still reads ${got.last ? 'on' : 'off'} ${timeoutMs / 1000} seconds after the press`);
  return true;
}

snippet('suntory.closeAnnouncements', 'Wait for Suntory\'s frame and close the announcement dialogs that open after a sign-in. with: as. saves: closed (a count). unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await need(page.locator('cus-user-profile-button'), 60_000, 'Suntory did not show the user button within 60 seconds'); // SuntoryAppShell.cs UserProfileButton
  let closed = 0;
  const pendo = page.locator('._pendo-step-container-styles').getByRole('button', { name: 'Okay, got it!' }); // SuntoryBasePage.cs PendoOkayButton
  const message = page.locator("button:has-text('Okay, got it!')"); // SuntoryAppShell.cs MessageFromCurveOkayButton
  for (let i = 0; i < 4 && (await shows(message, i === 0 ? 2_000 : 1_000)); i++) {
    const button = await ((await pendo.count()) > 0 ? pendo.first() : message.first()).elementHandle({ timeout: 2_000 });
    await button!.click({ timeout: 10_000 });
    // The dialog fades out, and a second look during the fade would count and press the same button again.
    await button!.waitForElementState('hidden', { timeout: 10_000 });
    closed++;
  }
  return { value: { closed } };
});

snippet('suntory.openPhonePanel', 'Open the phone panel, which exists once the window holds a seat. with: as, timeoutMs (15000). saves: connection. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const timeout = ms(args, 15_000);
  if (!(await firstShown([at(page, ID.body), at(page, ID.launcher)], timeout))) throw new Error('Suntory shows neither the phone button nor the phone panel, so this window holds no seat');
  // The button toggles, so a click on it while the panel is open would close the panel.
  if (!(await at(page, ID.body).isVisible())) await at(page, ID.launcher).click(); // SuntoryPhonePanel.cs OpenAsync
  await need(at(page, ID.body), timeout, 'the phone panel did not open');
  return { value: { connection: await firstAttribute(at(page, ID.connection), 'data-connection') } };
});

snippet('suntory.closePhonePanel', 'Collapse the phone panel. with: as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  if (await at(page, ID.body).isVisible()) await at(page, ID.collapse).click(); // SuntoryPhonePanel.cs CollapseAsync
  if (!(await gone(at(page, ID.body), 10_000))) throw new Error('the phone panel stayed open 10 seconds after the press');
});

snippet('suntory.readPhonePanel', 'Read the open phone panel as it is now. with: as. saves: connection, callState, callName, duration, muted, onHold, heldCalls, lastEndReason (each empty when the panel shows none). unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await need(at(page, ID.body), 5_000, 'the phone panel is closed; run suntory.openPhonePanel first');
  const value = {
    connection: (await firstAttribute(at(page, ID.connection), 'data-connection')) ?? '',
    callState: (await firstAttribute(at(page, ID.card), 'data-state')) ?? '',
    callName: await firstText(at(page, ID.name)),
    duration: await firstText(at(page, ID.duration)),
    muted: (await firstAttribute(at(page, ID.mute), 'aria-pressed')) === 'true',
    onHold: (await firstAttribute(at(page, ID.hold), 'aria-pressed')) === 'true',
    heldCalls: await at(page, ID.heldCall).count(),
    lastEndReason: (await firstAttribute(at(page, ID.panel), 'data-last-end-reason')) ?? '', // SuntoryPhonePanel.cs ReadLastEndReasonAsync
  };
  return { value, evidenceText: JSON.stringify(value, null, 2) };
});

snippet('suntory.pasteNumber', 'Paste a number into the dialpad, as a person does with the clipboard. with: number, as. saves: shown (the field afterwards). unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const field = at(page, ID.destination);
  await field.click();
  await field.fill('');
  // The dialpad cleans up a number only in its paste handler, which a plain fill never reaches.
  await field.evaluate((node, pasted) => {
    const data = new DataTransfer();
    data.setData('text/plain', pasted);
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, word(args, 'number')); // SuntoryPhonePanel.cs PasteDestinationAsync
  return { value: { shown: await field.inputValue() } };
});

snippet('suntory.hold', 'Put the call on hold and wait until the Hold button reads on. with: as, timeoutMs (15000). saves: changed. unproven', async (ctx, args) => ({ value: { changed: await setHold(await pageOf(ctx, args), true, ms(args, 15_000)) } }));

snippet('suntory.resume', 'Take the call off hold and wait until the Hold button reads off. with: as, timeoutMs (15000). saves: changed. unproven', async (ctx, args) => ({ value: { changed: await setHold(await pageOf(ctx, args), false, ms(args, 15_000)) } }));

async function typeTransfer(page: Page, destination: string): Promise<void> {
  const field = at(page, ID.transferTo);
  // The Transfer button toggles the field, so a press while the field shows would close it.
  if (!(await field.isVisible())) await pressEnabled(at(page, ID.transfer), 'the Transfer button', 15_000); // SuntoryPhonePanel.cs OpenTransferAsync
  await need(field, 10_000, 'the transfer field did not open');
  await field.click();
  await field.fill('');
  await field.pressSequentially(destination, { delay: 30 }); // SuntoryPhonePanel.cs EnterTransferDestinationAsync
}

snippet('suntory.transferNow', 'Transfer the call to a number or extension without asking first. with: destination, as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await typeTransfer(page, word(args, 'destination'));
  await pressEnabled(at(page, ID.transferNow), 'the "Transfer now" button', 10_000);
});

snippet('suntory.askFirst', 'Call a colleague before a transfer, with the caller waiting on hold. with: destination, as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await typeTransfer(page, word(args, 'destination'));
  await pressEnabled(at(page, ID.askFirst), 'the "Ask first" button', 10_000);
});

snippet('suntory.putThrough', 'Press "Put through" after the colleague answers, which joins the waiting caller and the colleague. with: as, timeoutMs (30000). unproven', async (ctx, args) => {
  // The button stays disabled until the colleague answers and the first caller is on hold.
  await pressEnabled(at(await pageOf(ctx, args), ID.putThrough), 'the "Put through" button', ms(args, 30_000));
});

snippet('suntory.neverMind', 'Press "Never mind" to end the call to the colleague and keep the caller. with: as. unproven', async (ctx, args) => {
  await pressEnabled(at(await pageOf(ctx, args), ID.neverMind), 'the "Never mind" button', 10_000);
});

snippet('suntory.waitForCallError', 'Wait until the phone panel reports a failed call. with: as, timeoutMs (30000). saves: message, failure. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const timeout = ms(args, 30_000);
  await need(at(page, ID.errorChip), timeout, `the phone panel reported no failed call within ${timeout / 1000} seconds`);
  return { value: { message: await firstText(at(page, ID.errorText)), failure: (await firstAttribute(at(page, ID.errorChip), 'data-failure')) ?? '' } };
});

snippet('suntory.waitForEndReason', 'Wait until the phone panel reports why the last call ended. with: reason (any reason without it), as, timeoutMs (15000). saves: reason. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const timeout = ms(args, 15_000);
  const wanted = args.reason === undefined ? undefined : word(args, 'reason');
  const got = await until(() => firstAttribute(at(page, ID.panel), 'data-last-end-reason'), (v) => (wanted === undefined ? !!v : v === wanted), timeout);
  if (!got.ok) throw new Error(`the phone panel reads the end reason "${got.last ?? 'none'}" after ${timeout / 1000} seconds${wanted === undefined ? '' : `; the step expects "${wanted}"`}`);
  return { value: { reason: got.last } };
});

const popCards = (page: Page): Locator => page.locator('[data-testid^="cph-call-pop-call-"]'); // SuntoryCallPopPanel.cs AnyCallCard

snippet('suntory.waitForCallPop', 'Wait until Suntory pops a ringing call, and read the card. with: match (one, several or unknown), as, timeoutMs (30000). saves: text (the whole card, the caller\'s name included), number, match, cards (a count). unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const timeout = ms(args, 30_000);
  const wanted = args.match === undefined ? undefined : text(args, 'match');
  // The card shows before the caller's name is looked up, so the match can still change for some seconds.
  const read = () =>
    popCards(page).evaluateAll((cards) =>
      cards
        .filter((c) => c.getClientRects().length > 0)
        .map((c) => ({
          text: (c as HTMLElement).innerText.split('\n').map((l) => l.trim()).filter(Boolean).join(' / '),
          number: (c.querySelector('.cph-call-pop-number')?.textContent ?? '').trim(),
          match: c.getAttribute('data-match') ?? '',
        })),
    );
  const got = await until(read, (cards) => cards.some((c) => wanted === undefined || c.match === wanted), timeout);
  if (!got.ok) throw new Error(got.last.length === 0 ? `no call popped up in Suntory within ${timeout / 1000} seconds` : `the call pop's match reads "${got.last.map((c) => c.match).join(', ')}" after ${timeout / 1000} seconds; the step expects "${wanted}"`);
  return { value: { ...got.last.find((c) => wanted === undefined || c.match === wanted)!, cards: got.last.length } };
});

snippet('suntory.waitForNoCallPop', 'Wait until Suntory shows no ringing call. with: as, timeoutMs (30000). unproven', async (ctx, args) => {
  const timeout = ms(args, 30_000);
  if (!(await gone(popCards(await pageOf(ctx, args)), timeout))) throw new Error(`a call pop is still on the page after ${timeout / 1000} seconds`);
});

snippet('suntory.decline', 'Decline the ringing call on this device. with: as, timeoutMs (30000). unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const timeout = ms(args, 30_000);
  await need(at(page, ID.popDecline), timeout, `no call with a Decline button popped up in Suntory within ${timeout / 1000} seconds`);
  await at(page, ID.popDecline).first().click();
});

snippet('suntory.dismissCallPop', 'Close the call pop in this browser and leave the call ringing elsewhere. with: as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const close = page.locator('[data-testid^="cph-call-pop-dismiss-"]'); // SuntoryCallPopPanel.cs AnyCallDismiss
  await need(close, 10_000, 'the call pop offers no close button; it offers one only when this browser holds no softphone call');
  await close.first().click();
});

snippet('suntory.openContact', 'Search for a patient in Suntory\'s side panel, and open the profile section. with: search, personId, as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const id = word(args, 'personId');
  const field = at(page, 'patient-search-field').locator('[data-testid="contact-search-input"]').first();
  await field.fill(word(args, 'search'), { timeout: 30_000 }); // SidekickPanel.cs OpenFromSearchAsync
  const result = at(page, `contact-search-result-${id}`);
  await need(result, 15_000, `the search lists no person ${id}`);
  await result.first().click();
  const panel = page.locator('csk-sidekick-panel').first(); // SidekickPanel.cs WaitForPanelToLoadAsync
  await need(panel.locator('.patient-title'), 10_000, 'the side panel did not show the person within 10 seconds');
  const section = panel.locator("[cskSidekickSection='profile']");
  const header = section.locator('mat-expansion-panel-header');
  await need(header, 10_000, 'the side panel shows no profile section');
  const shownId = async () => (await firstText(at(page, 'patient-profile-div').locator('[data-testid="contact-id"]'))).replace(/\D/g, ''); // SidekickPanel.cs GetSidekickProfileId
  // The panel keeps the earlier person for a moment and rebuilds its sections when the new one lands, so the id decides.
  const body = section.locator('.mat-expansion-panel-body');
  const got = await until(async () => {
    if ((await header.getAttribute('aria-expanded', { timeout: 2_000 }).catch(() => 'true')) !== 'true') {
      await header.locator('.mat-expansion-indicator').click({ timeout: 2_000 }).catch(() => undefined); // SidekickPanel.cs ExpandProfilePanel
      await shows(body, 2_000);
    }
    return (await body.isVisible()) ? await shownId() : 'closed';
  }, (v) => v === id, 20_000, 500);
  if (!got.ok) throw new Error(got.last === 'closed' ? 'the profile section did not open within 20 seconds' : got.last === '' ? 'the profile shows no contact id, so alice cannot tell whose numbers it lists' : `the side panel's profile never showed person ${id} within 20 seconds`);
});

snippet('suntory.clickToCall', 'Press the call button beside a patient\'s phone number in Suntory\'s side panel, which places a call. with: field (the number\'s test id, such as cell-phone), as, timeoutMs (15000). unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const field = word(args, 'field');
  const dial = at(page, 'patient-profile-div').locator(`[data-testid="${field}"]`).locator('[data-testid="cmv-softphone-dial"]'); // SuntoryPhonePanel.cs DialControlFor
  await need(dial, ms(args, 15_000), `Suntory shows no call button beside "${field}"`);
  await pressEnabled(dial.locator('button'), `the call button beside "${field}"`, 10_000);
});

snippet('suntory.sendSeatVerification', 'Press Verify in the open seat picker and check that Suntory sent the verification email. with: as, timeoutMs (30000). unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const timeout = ms(args, 30_000);
  await need(at(page, 'cph-seat-picker-verify-button'), timeout, 'the seat picker offers no Verify button'); // SuntoryCallPopPanel.cs SeatPickerVerify
  const sent = at(page, 'cph-seat-picker-link-sent'); // SuntoryCallPopPanel.cs SeatPickerLinkSent
  const failed = at(page, 'cph-seat-picker-link-failed'); // SuntoryCallPopPanel.cs SeatPickerLinkFailed
  const answer = await answerTo(page, () => at(page, 'cph-seat-picker-verify-button').click(), { sent: () => sent.isVisible(), failed: () => failed.isVisible() }, timeout);
  if (answer !== 'sent') throw new Error(answer === 'failed' ? `the seat picker says the email failed: ${await firstText(failed)}` : `the seat picker reported no email within ${timeout / 1000} seconds`);
});
