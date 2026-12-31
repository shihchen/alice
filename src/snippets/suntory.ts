import type { Locator, Page } from 'playwright';
import { allowed, pageName, snippet, text, type SnippetContext } from './registry.js';

// Ported from automated-testing feature/curve-phones: SsoLoginPage, SuntoryCallPopPanel, SuntoryPhonePanel, SuntorySeat.
const ID = {
  loginUsername: 'login-username-input',
  loginPassword: 'login-password-input',
  loginSubmit: 'login-submit-button',
  loginError: 'login-error',
  seatSetup: 'st-curve-phones-seat-setup',
  seatPicker: 'cph-seat-picker',
  seatSelect: 'cph-seat-picker-select',
  seatSave: 'cph-seat-picker-save-button',
  seatCancel: 'cph-seat-picker-cancel-button',
  seatEmpty: 'cph-seat-picker-empty',
  seatUnavailable: 'cph-seat-picker-unavailable',
  seatRetry: 'cph-seat-picker-retry-button',
  seatOptionPrefix: 'cph-seat-picker-seat-',
  // cu-button appends "-icon-button" to the prefix its template names.
  launcher: 'cph-phone-panel-launcher-icon-button',
  panel: 'cph-phone-panel',
  panelBody: 'cph-phone-panel-body',
  connection: 'cph-phone-panel-connection',
  destination: 'cph-phone-dialpad-destination',
  call: 'cph-phone-dialpad-call-icon-button',
  callCard: 'cph-phone-call',
  mute: 'cph-phone-call-mute',
  hangUp: 'cph-phone-call-hang-up-icon-button',
  popAnswer: 'cph-call-pop-answer-icon-button',
} as const;

const SETTLE_MS = 15_000;
const REGISTRATION_MS = 45_000;

const at = (page: Page, id: string): Locator => page.locator(`[data-testid="${id}"]`);
const pageOf = (ctx: SnippetContext, args: Record<string, unknown>): Promise<Page> => ctx.session.page(pageName(args));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, timeoutMs: number, everyMs = 250): Promise<{ ok: boolean; last: T }> {
  const deadline = Date.now() + timeoutMs;
  let last = await read();
  while (!done(last) && Date.now() < deadline) {
    await sleep(everyMs);
    last = await read();
  }
  return { ok: done(last), last };
}

async function openSeatPicker(page: Page): Promise<void> {
  // The trigger has no test id, and its wide and narrow variants both stay in the page.
  await page.locator('button.user-button:visible, button.user-icon-button:visible').first().click();
  // The menu item shows only after the server confirms that the practice has a seat.
  await at(page, ID.seatSetup).click({ timeout: SETTLE_MS });
  await at(page, ID.seatPicker).waitFor();
  const settled = page.locator(
    `[data-testid="${ID.seatSelect}"], [data-testid="${ID.seatUnavailable}"], [data-testid="${ID.seatEmpty}"]`,
  );
  await settled.first().waitFor({ timeout: SETTLE_MS });
  if (await at(page, ID.seatUnavailable).isVisible()) {
    await at(page, ID.seatRetry).click();
    await settled.first().waitFor({ timeout: SETTLE_MS });
  }
  if (!(await at(page, ID.seatSelect).isVisible())) {
    throw new Error('the seat picker offers no seat to this Curve user');
  }
}

async function readSeats(page: Page): Promise<Array<{ id: string; name: string }>> {
  await at(page, ID.seatSelect).click();
  const options = page.locator(`[data-testid^="${ID.seatOptionPrefix}"]`);
  await options.first().waitFor();
  const seats = await options.evaluateAll(
    (nodes, prefix) =>
      nodes.map((n) => ({ id: (n.getAttribute('data-testid') ?? '').slice(prefix.length), name: (n.textContent ?? '').trim() })),
    ID.seatOptionPrefix,
  );
  return seats.filter((s) => s.id !== 'none');
}

snippet(
  'suntory.signIn',
  'Sign in through Curve Directory and open Suntory. with: heroUrl, suntoryUrl, username, password, as',
  async (ctx, args) => {
    const page = await pageOf(ctx, args);
    await page.goto(allowed(text(args, 'heroUrl')));
    await at(page, ID.loginUsername).waitFor({ timeout: 60_000 });
    await at(page, ID.loginUsername).fill(text(args, 'username'));
    await at(page, ID.loginSubmit).click();
    await at(page, ID.loginPassword).fill(text(args, 'password'));
    await at(page, ID.loginSubmit).click();

    const gone = at(page, ID.loginPassword).waitFor({ state: 'hidden', timeout: 30_000 }).then(() => 'in' as const);
    const refused = at(page, ID.loginError).waitFor({ state: 'visible', timeout: 30_000 }).then(() => 'refused' as const);
    const outcome = await Promise.race([gone, refused]).catch(() => 'stuck' as const);
    if (outcome === 'refused') throw new Error(`Curve Directory refused the sign-in: ${(await at(page, ID.loginError).innerText()).trim()}`);
    if (outcome === 'stuck') throw new Error('the sign-in page neither let the user in nor showed an error within 30 seconds');

    await page.waitForLoadState('domcontentloaded');
    await page.goto(`${allowed(text(args, 'suntoryUrl')).replace(/\/?$/, '/')}operatory/daily`);
    await page.locator('button.user-button:visible, button.user-icon-button:visible').first().waitFor({ timeout: 60_000 });
  },
);

snippet('suntory.open', 'Open Suntory in a window that is already signed in. with: suntoryUrl, as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await page.goto(`${allowed(text(args, 'suntoryUrl')).replace(/\/?$/, '/')}operatory/daily`);
  await page.locator('button.user-button:visible, button.user-icon-button:visible').first().waitFor({ timeout: 60_000 });
});

snippet('suntory.listSeats', 'Read the phone seats that the seat picker offers. with: as. saves: list (id, name of each seat), names (one text)', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await openSeatPicker(page);
  const seats = await readSeats(page);
  // Escape closes the option list only; the dialog itself closes through Cancel.
  await page.keyboard.press('Escape');
  await at(page, ID.seatCancel).click();
  await at(page, ID.seatPicker).waitFor({ state: 'hidden' });
  return { value: { list: seats, names: seats.map((s) => s.name).join(', ') }, evidenceText: seats.map((s) => `${s.id}  ${s.name}`).join('\n') };
});

snippet(
  'suntory.takeSeat',
  'Choose a phone seat by name or id and wait until the phone panel reads Ready. with: seat, as. saves: id, name, connection',
  async (ctx, args) => {
    const page = await pageOf(ctx, args);
    const wanted = text(args, 'seat');
    await openSeatPicker(page);
    const seats = await readSeats(page);
    const seat = seats.find((s) => s.id === wanted) ?? seats.find((s) => s.name === wanted) ?? seats.find((s) => s.name.includes(wanted));
    if (!seat) throw new Error(`the seat picker offers no seat "${wanted}"; it offers: ${seats.map((s) => s.name).join(', ')}`);
    await at(page, `${ID.seatOptionPrefix}${seat.id}`).click();
    // Choosing changes nothing by itself: the dialog hands the seat over when Save closes it.
    await at(page, ID.seatSave).click();
    await at(page, ID.seatPicker).waitFor({ state: 'hidden' });

    // The launcher toggles, so a click on it while the panel is open would close the panel.
    await at(page, ID.launcher).or(at(page, ID.panelBody)).first().waitFor({ timeout: SETTLE_MS });
    if (!(await at(page, ID.panelBody).isVisible())) await at(page, ID.launcher).click();
    await at(page, ID.panelBody).waitFor({ timeout: SETTLE_MS });

    const read = async () => ((await at(page, ID.connection).isVisible()) ? await at(page, ID.connection).getAttribute('data-connection') : null);
    let ready = await until(read, (v) => v === 'Ready', 10_000, 500);
    let closedTabs = 0;
    if (ready.last === 'Standby') {
      // Standby means another tab of this browser holds the phone, so the other tabs go and this one takes over.
      for (const other of page.context().pages()) {
        if (other !== page) {
          await other.close();
          closedTabs++;
        }
      }
    }
    if (!ready.ok) ready = await until(read, (v) => v === 'Ready', REGISTRATION_MS, 500);
    if (!ready.ok) {
      const tabs = ready.last === 'Standby' ? `; alice closed ${closedTabs} other tab(s) of this browser, and the panel still says another tab has the phone` : '';
      throw new Error(`the phone panel on seat "${seat.name}" reads "${ready.last ?? 'no panel'}" and never reached Ready${tabs}`);
    }
    return { value: { id: seat.id, name: seat.name, connection: ready.last, closedTabs } };
  },
);

snippet('suntory.call', 'Type a number or extension into the phone panel and press Call. with: destination, as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const field = at(page, ID.destination);
  await field.click();
  await field.fill('');
  // Typed key by key: the field is a dialpad that acts on each keystroke.
  await field.pressSequentially(String(args.destination ?? ''), { delay: 30 });
  await at(page, ID.call).click();
});

snippet('suntory.answer', 'Answer the call that pops up in Suntory. with: as, timeoutMs', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const timeout = Number(args.timeoutMs ?? 30_000);
  try {
    await at(page, ID.popAnswer).waitFor({ state: 'visible', timeout });
  } catch {
    throw new Error(`no call popped up in Suntory within ${timeout / 1000} seconds`);
  }
  await at(page, ID.popAnswer).click();
});

snippet(
  'suntory.waitForCallState',
  'Wait until the call card reads a state: connecting, ringing, active or held. with: state, as, timeoutMs. saves: state, seconds, seen',
  async (ctx, args) => {
    const page = await pageOf(ctx, args);
    const wanted = text(args, 'state');
    const timeout = Number(args.timeoutMs ?? 30_000);
    const started = Date.now();
    // One read of the page as it is: a card that leaves between two reads would stall the second read.
    const read = () =>
      at(page, ID.callCard).evaluateAll((cards) => cards.filter((c) => c.getClientRects().length > 0).map((c) => c.getAttribute('data-state'))[0] ?? null);
    const seen: string[] = [];
    const got = await until(
      async () => {
        const state = await read();
        if (seen.at(-1) !== String(state)) seen.push(String(state));
        return state;
      },
      (v) => v === wanted,
      timeout,
    );
    if (!got.ok) throw new Error(`the call never read "${wanted}" within ${timeout / 1000} seconds; the call card read: ${seen.join(', ')}`);
    return { value: { state: wanted, seconds: (Date.now() - started) / 1000, seen } };
  },
);

snippet('suntory.mute', 'Press Mute on the call and report whether Mute is on. with: as. saves: muted', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await at(page, ID.mute).click();
  const pressed = await until(() => at(page, ID.mute).getAttribute('aria-pressed'), (v) => v === 'true' || v === 'false', 5_000);
  return { value: { muted: pressed.last === 'true' } };
});

snippet('suntory.hangUp', 'Press Hang Up when a call is up. with: as. saves: hungUp', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  if (!(await at(page, ID.hangUp).isVisible())) return { value: { hungUp: false } };
  await at(page, ID.hangUp).click();
  await at(page, ID.hangUp).waitFor({ state: 'hidden', timeout: 15_000 });
  return { value: { hungUp: true } };
});

snippet('suntory.leaveSeat', 'Give the phone seat back, so the seat stops ringing in this browser. with: as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await openSeatPicker(page);
  await at(page, ID.seatSelect).click();
  await at(page, `${ID.seatOptionPrefix}none`).click();
  await at(page, ID.seatSave).click();
  await at(page, ID.seatPicker).waitFor({ state: 'hidden' });
});
