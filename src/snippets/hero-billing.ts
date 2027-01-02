import type { Locator, Page } from 'playwright';
import { snippet, text } from './registry.js';
import { gone, list, ms, need, pageOf, shows, sleep, squeeze, until, word } from './page.js';

type Args = Record<string, unknown>;

const optional = (args: Args, key: string): string => (typeof args[key] === 'string' || typeof args[key] === 'number' ? String(args[key]) : '');

// "$1,020.50" on the page and 1020.5 in a step name one amount.
function money(value: string): string {
  // The billing list writes a payment or a credit in brackets, as "($40.00)".
  const bracketed = /^\s*\(.*\)\s*$/.test(value);
  const digits = value.replace(/[$,\s()]/g, '');
  if (digits === '' || !Number.isFinite(Number(digits))) throw new Error(`"${value}" is not an amount; write 20.00`);
  return (bracketed ? -Number(digits) : Number(digits)).toFixed(2);
}

function expectAmount(args: Args, key: string, shown: string, what: string): void {
  const wanted = optional(args, key);
  if (wanted !== '' && money(wanted) !== shown) throw new Error(`${what} is ${shown}; the step wants ${money(wanted)}`);
}

function expectText(args: Args, key: string, shown: string, what: string): void {
  const wanted = optional(args, key);
  if (wanted !== '' && wanted !== shown) throw new Error(`${what} is ${shown || 'empty'}; the step wants ${wanted}`);
}

const form = (page: Page): Locator => page.locator('.transaction-edit-page').first();
const transactions = (page: Page): Locator => page.locator('transaction-list').first();

// BillingItemContainer.cs XPathForContainer: a row of the billing list is named by its "Invoice #12" text.
const rowOf = (page: Page, number: string): Locator =>
  page.locator(`//transaction-list//invoice-summary//*[contains(@class,'transaction-summary-component') and .//*[normalize-space(text())='Invoice #${number}']]`).first();

// A step that names no invoice means the newest one, which holds the highest number wherever the list puts the row.
async function invoiceRow(page: Page, number: string, after = 0): Promise<Locator> {
  if (number !== '') {
    await need(rowOf(page, number), 30_000, `the billing list shows no invoice ${number}`);
    return rowOf(page, number);
  }
  const names = page.locator('transaction-list invoice-summary .transaction-name');
  const highest = async () => Math.max(0, ...(await names.allInnerTexts()).map((name) => Number(/^\s*Invoice #(\d+)/.exec(name)?.[1] ?? 0)));
  const found = await until(highest, (n) => n > after, 30_000);
  if (!found.ok) throw new Error(after === 0 ? 'the billing list shows no invoice' : `the billing list shows no invoice above number ${after}; the newest is ${found.last}`);
  return rowOf(page, String(found.last));
}

const amounts = async (labels: Locator): Promise<string[]> => (await labels.allInnerTexts()).map(money);

snippet('hero.openBilling', 'Open one patient\'s Billing page in Hero and wait for the list of invoices and payments. with: patientId, as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await page.goto(`${new URL(page.url()).origin}/#/main/main_pane/billingPane/${word(args, 'patientId')}`); // BillingModule.cs NavigateToByIdAsync
  await need(transactions(page), 60_000, 'Hero showed no billing list within 60 seconds');
  await sleep(1_500);
});

snippet('hero.readLastInvoiceNumber', 'Read the highest invoice number in the patient\'s billing list, for a later step that must tell a new invoice from the old ones. with: as. saves: number (0 for a list without an invoice)', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await need(transactions(page), 30_000, 'the window shows no billing list; open the patient\'s Billing page first');
  // The list fills in after the page opens, so the number is read once two readings agree.
  const names = page.locator('transaction-list invoice-summary .transaction-name');
  const highest = async () => Math.max(0, ...(await names.allInnerTexts()).map((name) => Number(/^\s*Invoice #(\d+)/.exec(name)?.[1] ?? 0)));
  let last = -1;
  const settled = await until(highest, (n) => { const same = n === last; last = n; return same; }, 10_000, 1_000);
  return { value: { number: String(settled.last) } };
});

snippet('hero.readInvoiceForm', 'Read the Add invoice form that Hero opens after Check Out: the line items and the Total row. with: lineItems (a list; the step fails when a named item is absent), insurance, patient, total (amounts such as 20.00; the step fails on another amount), as. saves: items (a list of names), count, insurance, patient, total, owing', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const invoice = page.locator('.invoice-create-component').first(); // InvoiceCreateForm.cs
  await need(invoice, 60_000, 'Hero showed no Add invoice form within 60 seconds');
  const footer = invoice.locator('.line-item-footer .currency-label');
  // The totals come in after the rows, so the form is read once the Total row holds its four amounts.
  const settled = await until(() => footer.count(), (n) => n >= 4, 15_000);
  if (!settled.ok) throw new Error(`the Add invoice form's Total row shows ${settled.last} amount(s); a loaded form shows 4`);
  const items = (await invoice.locator('.line-item-body .line-item-row line-item-dotted-name').allInnerTexts()).map(squeeze);
  for (const wanted of args.lineItems === undefined ? [] : list(args, 'lineItems')) {
    if (!items.some((item) => item.includes(wanted))) throw new Error(`the Add invoice form shows no ${wanted}; the form shows ${items.join(', ') || 'no line item'}`);
  }
  const [insurance, patient, total, owing] = await amounts(footer);
  expectAmount(args, 'insurance', insurance, 'the invoice form\'s insurance total');
  expectAmount(args, 'patient', patient, 'the invoice form\'s patient total');
  expectAmount(args, 'total', total, 'the invoice form\'s total');
  return { value: { items, count: items.length, insurance, patient, total, owing } };
});

snippet('hero.addInvoiceLineItem', 'Press "Line item" in an invoice form, search a procedure code or item name and choose the match. with: procedure (a code such as D1110, or an item name), as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const procedure = text(args, 'procedure');
  const rows = form(page).locator('.line-item-body .line-item-row');
  const before = await rows.count();
  const selector = page.locator('.cdk-overlay-pane').filter({ hasText: 'Line item selector' }).last();
  // A new invoice opens with the selector already up, and the selector covers the Line item button.
  if (!(await shows(selector, 2_000))) await form(page).locator('button.line-item-button').first().click();
  await need(selector, 15_000, 'the Line item press opened no Line item selector');
  await selector.locator('input').first().pressSequentially(procedure, { delay: 60 });
  // The selector lists every procedure at first, so the step waits for the list that the search narrowed.
  await sleep(1_000);
  const match = selector.getByText(procedure, { exact: false }).last();
  await need(match, 15_000, `the Line item selector lists no ${procedure}`);
  await match.click();
  await selector.locator('button').filter({ hasText: /^\s*Add\s*$/ }).last().click();
  if (!(await gone(selector, 15_000))) throw new Error(`the Line item selector stayed open after ${procedure} was chosen`);
  const added = await until(() => rows.count(), (n) => n > before, 15_000);
  if (!added.ok) throw new Error(`the invoice form shows ${added.last} line item(s) after ${procedure} was chosen, as before`);
});

snippet('hero.submitTransaction', 'Press the button that saves the open billing form, such as Add on an invoice or a payment, and wait until the form closes. Hero asks a question first when the clinic in the header is another clinic than the invoice\'s. with: button (Add), confirm (words of the question that Hero must ask; the step then presses Yes, and fails when Hero asks nothing), opens (the title of a dialog that the press must open, such as Overpayment; the step then ends with the dialog open), as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const button = optional(args, 'button') || 'Add';
  await need(form(page), 30_000, 'Hero shows no open billing form');
  const press = form(page).locator(`xpath=.//*[contains(@class,'button-row')]//button[normalize-space(.)="${button.replace(/"/g, '')}"]`).last(); // BillingTransactionForm.cs XPathForButton
  await need(press, 15_000, `the billing form shows no ${button} button`);
  await press.click();
  const question = page.locator('.cdk-overlay-pane').filter({ hasText: 'Confirm transaction' }).last();
  if (await shows(question, optional(args, 'confirm') === '' ? 2_000 : 10_000)) {
    const asked = squeeze(await question.innerText());
    if (optional(args, 'confirm') === '') throw new Error(`Hero asks before the save, and the step names no confirm: ${asked}`);
    if (!asked.includes(optional(args, 'confirm'))) throw new Error(`Hero's question is "${asked}"; the step wants "${optional(args, 'confirm')}"`);
    await question.locator('button').filter({ hasText: /^\s*Yes\s*$/ }).first().click();
  } else if (optional(args, 'confirm') !== '') {
    throw new Error(`Hero asked no question after the ${button} press; the step wants "${optional(args, 'confirm')}"`);
  }
  if (optional(args, 'opens') !== '') {
    await need(page.locator('.cdk-overlay-pane').filter({ hasText: optional(args, 'opens') }).last(), 15_000, `the ${button} press opened no ${optional(args, 'opens')} dialog`);
    return;
  }
  if (!(await gone(form(page), 30_000))) {
    const asks = squeeze(await page.locator('.cdk-overlay-pane mat-dialog-container').last().innerText({ timeout: 1_000 }).catch(() => ''));
    if (asks !== '') throw new Error(`Hero opened a dialog after the ${button} press, and the step names none in "opens": ${asks}`);
    const problem = squeeze((await page.locator('mat-error').allInnerTexts()).join(' '));
    throw new Error(`the billing form stayed open after the ${button} press${problem ? `: ${problem}` : ''}`);
  }
  await need(transactions(page), 30_000, 'Hero showed no billing list after the form closed');
});

snippet('hero.readInvoice', 'Read one invoice in the billing list: what insurance owes, what the patient owes, the amount and the clinic. with: number (the newest invoice when absent), after (an invoice number; the newest invoice must be above it, which proves that the invoice is new), insurance, patient, amount (amounts; the step fails on another amount), clinic, as, timeoutMs (15000). saves: number, insurance, patient, amount, clinic, patientName', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const row = await invoiceRow(page, optional(args, 'number'), Number(optional(args, 'after') || 0));
  const read = async () => {
    const name = squeeze(await row.locator('.transaction-name').first().innerText());
    // Hero takes the amount's button away once nothing is owed.
    const owing = async (icon: string) => {
      const amount = row.locator(`button:has(mat-icon.${icon}) .button-text`);
      return (await amount.count()) === 0 ? '0.00' : money(await amount.first().innerText());
    };
    return {
      number: name.replace(/^Invoice #/, ''),
      insurance: await owing('insurance-ar'),
      patient: await owing('patient-ar'),
      amount: money(await row.locator('.amount-column').first().innerText()),
      clinic: squeeze(await row.locator('.clinic-column').first().innerText()),
      patientName: squeeze(await row.locator('.patient-column').first().innerText()),
    };
  };
  const wants = (key: string, shown: string) => optional(args, key) === '' || money(optional(args, key)) === shown;
  // A payment lowers the owing amounts a moment after its form closes.
  const got = await until(read, (v) => wants('insurance', v.insurance) && wants('patient', v.patient) && wants('amount', v.amount), ms(args, 15_000));
  expectAmount(args, 'insurance', got.last.insurance, `invoice ${got.last.number}'s insurance owing`);
  expectAmount(args, 'patient', got.last.patient, `invoice ${got.last.number}'s patient owing`);
  expectAmount(args, 'amount', got.last.amount, `invoice ${got.last.number}'s amount`);
  expectText(args, 'clinic', got.last.clinic, `invoice ${got.last.number}'s clinic`);
  return { value: got.last };
});

async function openInvoiceMenu(page: Page, number: string): Promise<Locator> {
  const row = await invoiceRow(page, number);
  await row.locator('button.menu-button').first().click();
  const items = page.locator('.cdk-overlay-container button.mat-menu-item');
  await need(items.first(), 10_000, 'the invoice\'s menu button opened no menu');
  return items;
}

// Hero draws an icon as a word inside the element, such as add_circle, and a person's initials as a badge, so the words are read without both.
const words = (all: Locator): Promise<string[]> =>
  all.evaluateAll((nodes) => nodes.map((node) => {
    const copy = node.cloneNode(true) as Element;
    copy.querySelectorAll('mat-icon, identity-icon').forEach((icon) => icon.remove());
    return (copy.textContent ?? '').split(/\s+/).filter(Boolean).join(' ');
  }));

async function pressMenuItem(items: Locator, item: string): Promise<void> {
  const found = await until(async () => (await words(items)).indexOf(item), (index) => index >= 0, 10_000);
  if (!found.ok) throw new Error(`the menu offers no "${item}"; the menu offers ${(await words(items)).join(', ')}`);
  await items.nth(found.last).click();
}

snippet('hero.pressInvoiceMenu', 'Open one invoice\'s menu in the billing list and press an item, such as "Add Adjustment" or "Void Invoice"; "then" presses an item of the submenu that opens, such as Claims then "Batch Claim". with: number (the newest invoice when absent), item, then, as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const items = await openInvoiceMenu(page, optional(args, 'number'));
  await pressMenuItem(items, text(args, 'item'));
  if (optional(args, 'then') !== '') await pressMenuItem(items, text(args, 'then'));
});

// Hero draws the rows under an invoice only while the list is unfolded.
async function unfold(page: Page): Promise<void> {
  const more = page.locator('button:has(mat-icon:text-is("unfold_more"))').first();
  if (await shows(more, 1_000)) await more.click();
}

type Entry = { kind: string; number: string; details: string; amount: string; balance: string };

async function entries(page: Page): Promise<Array<Entry & { index: number }>> {
  const rows = await transactions(page).locator('.transaction-summary-component').evaluateAll((all) =>
    all.map((row) => ['.transaction-name', '.details-column', '.amount-column', '.running-balance-column'].map((column) => {
      const copy = row.querySelector(`:scope > ${column}, :scope > * > ${column}`)?.cloneNode(true) as Element | undefined;
      copy?.querySelectorAll('mat-icon').forEach((icon) => icon.remove());
      return (copy?.textContent ?? '').split(/\s+/).filter(Boolean).join(' ');
    })));
  return rows.map(([name, details, amount, balance], index) => {
    const named = /^(.*?) #(\d+)$/.exec(name);
    return { index, kind: named?.[1] ?? name, number: named?.[2] ?? '', details, amount: amount === '' ? '' : money(amount), balance: balance === '' ? '' : money(balance) };
  });
}

async function entry(page: Page, args: Args, timeoutMs = 20_000): Promise<Entry & { index: number }> {
  await need(transactions(page), 30_000, 'the window shows no billing list; open the patient\'s Billing page first');
  const after = Number(optional(args, 'after') || 0);
  const find = async () => {
    await unfold(page);
    return (await entries(page)).filter((row) => (optional(args, 'kind') === '' || row.kind === optional(args, 'kind')) && (optional(args, 'number') === '' || row.number === optional(args, 'number')) && Number(row.number) > after);
  };
  const found = await until(find, (rows) => rows.length > 0, timeoutMs, 1_000);
  if (!found.ok) {
    const shown = (await entries(page)).map((row) => `${row.kind} #${row.number}`).join(', ');
    throw new Error(`the billing list shows no ${optional(args, 'kind') || 'transaction'}${optional(args, 'number') ? ` #${optional(args, 'number')}` : ''}${after ? ` above number ${after}` : ''}; the list shows ${shown || 'nothing'}`);
  }
  // Without a number the newest match counts, and Hero numbers transactions in the order of their making.
  return found.last.reduce((a, b) => (Number(b.number) > Number(a.number) ? b : a));
}

snippet('hero.readTransaction', 'Read one row of the patient\'s billing list, such as an adjustment, a payment or a refund. A payment or a credit is a negative amount. with: kind (the row\'s name before the number: Invoice, Adjustment, "Patient payment", "Insurance payment"), number (the newest row of the kind when absent), after (a transaction number; the row must be above it, which proves that the row is new), details (such as "Debit Adjustment" or "Ponyo Workflow Visa"), amount, balance (the running balance; the step fails on another value), as, timeoutMs (15000). saves: kind, number, details, amount, balance', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  // A void or a payment redraws a row a moment after the row first shows, so the wanted values get time to arrive.
  const fits = (now: Entry) => (optional(args, 'details') === '' || now.details === optional(args, 'details')) && (['amount', 'balance'] as const).every((key) => optional(args, key) === '' || now[key] === money(optional(args, key)));
  const row = (await until(() => entry(page, args), fits, ms(args, 15_000), 1_000)).last;
  const what = `${row.kind} #${row.number}`;
  expectText(args, 'details', row.details, `${what}'s details`);
  expectAmount(args, 'amount', row.amount, `${what}'s amount`);
  expectAmount(args, 'balance', row.balance, `the balance after ${what}`);
  return { value: { kind: row.kind, number: row.number, details: row.details, amount: row.amount, balance: row.balance } };
});

snippet('hero.pressTransactionMenu', 'Open the menu of one row of the billing list, such as a payment or an adjustment, and press an item, such as Void. with: kind, number, item, as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const row = await entry(page, { kind: text(args, 'kind'), number: text(args, 'number') });
  await transactions(page).locator('.transaction-summary-component').nth(row.index).locator('button.menu-button').first().click();
  const items = page.locator('.cdk-overlay-container button.mat-menu-item');
  await need(items.first(), 10_000, `the menu button of ${row.kind} #${row.number} opened no menu`);
  await pressMenuItem(items, text(args, 'item'));
});

snippet('hero.pressBillingButton', 'Press one of the buttons above the patient\'s billing list: Invoice, "Account payment", Deposit or More (the three dots). "Account payment" and More open a menu, so name the menu\'s item too, such as "Patient account payment" or "Credit refund". with: button, item (an item of the menu that the button opens), as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await need(transactions(page), 30_000, 'the window shows no billing list; open the patient\'s Billing page first');
  const name = text(args, 'button');
  const button = name === 'More' ? page.locator('button.more-button').first() : page.locator('button.transaction-button, button.transaction-dropdown-button').filter({ hasText: new RegExp(`^\\s*(add_circle\\s*)?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s*arrow_drop_down)?\\s*$`) }).first();
  await need(button, 15_000, `the Billing page shows no ${name} button`);
  await button.click();
  if (optional(args, 'item') === '') return;
  const items = page.locator('.cdk-overlay-container button.mat-menu-item');
  await need(items.first(), 10_000, `the ${name} button opened no menu`);
  await pressMenuItem(items, text(args, 'item'));
});

snippet('hero.answerBillingQuestion', 'Press one button in a question that Hero\'s Billing page asks, such as Void in "Void this invoice?". with: question (words that the question must hold), button, as. saves: asked (the question\'s words)', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const question = page.locator('.cdk-overlay-pane').filter({ hasText: text(args, 'question') }).last();
  await need(question, 15_000, `Hero asks no question with the words "${text(args, 'question')}"`);
  const asked = squeeze(await question.innerText());
  const button = question.locator('button').filter({ hasText: new RegExp(`^\\s*${text(args, 'button').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`) }).first();
  await need(button, 5_000, `the question has no ${text(args, 'button')} button: ${asked}`);
  await button.click();
  if (!(await gone(button, 15_000))) throw new Error(`the question stayed open after the ${text(args, 'button')} press: ${asked}`);
  return { value: { asked } };
});

snippet('hero.answerOverpayment', 'Answer Hero\'s Overpayment dialog, which opens when a payment is larger than what the invoice owes or when a paid invoice is voided, and press Save. with: amount (what Hero must call overpaid), option ("Save as credit", which Hero has chosen, or "Refund to Responsible Party"), type (the payment type of a refund), as. saves: amount, option', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const dialog = page.locator('.cdk-overlay-pane').filter({ has: page.locator('overpayment-dialog') }).last();
  await need(dialog, 15_000, 'Hero shows no Overpayment dialog');
  const said = squeeze(await dialog.locator('.dialog-subtitle').first().innerText());
  const amount = money(/\$[\d,.]+\d/.exec(said)?.[0] ?? '');
  expectAmount(args, 'amount', amount, 'the overpaid amount in Hero\'s dialog');
  if (optional(args, 'option') !== '') {
    const choice = dialog.locator('mat-radio-button').filter({ hasText: new RegExp(`^\\s*${optional(args, 'option')}\\s*$`) }).first();
    await need(choice, 5_000, `the Overpayment dialog offers no "${optional(args, 'option')}"; the dialog offers ${(await dialog.locator('mat-radio-button').allInnerTexts()).map(squeeze).join(', ')}`);
    await choice.locator('label').first().click();
  }
  if (optional(args, 'type') !== '') {
    await dialog.locator('mat-select').first().click();
    const options = page.locator('.cdk-overlay-container mat-option');
    const found = await until(async () => (await words(options)).indexOf(optional(args, 'type')), (index) => index >= 0, 10_000);
    if (!found.ok) throw new Error(`the Overpayment dialog offers no payment type "${optional(args, 'type')}"; the dialog offers ${(await words(options)).join(', ')}`);
    await options.nth(found.last).click();
  }
  const option = squeeze(await dialog.locator('mat-radio-button.mat-radio-checked').first().innerText());
  await dialog.locator('button').filter({ hasText: /^\s*Save\s*$/ }).first().click();
  if (!(await gone(dialog, 30_000))) throw new Error(`the Overpayment dialog stayed open after the Save press: ${squeeze(await dialog.innerText())}`);
  await need(transactions(page), 30_000, 'Hero showed no billing list after the Overpayment dialog closed');
  return { value: { amount, option } };
});

// Hero fills the summary after the list, and a patient without credit has no credit sentence at all,
// so a reading counts once the Total row is there and two readings a second apart agree.
async function account(page: Page): Promise<{ owing: string; credit: string }> {
  const summary = page.locator('xpath=//*[normalize-space(text())="Account Summary"]/ancestor::*[3]').first();
  const read = async () => {
    const shown = squeeze(await summary.innerText().catch(() => ''));
    const totals = /Total ((?:\(?\$[\d,.]+\)? ?){5})/.exec(shown.replace(/^.*Other Insurance/, ''))?.[1].trim().split(' ') ?? [];
    return totals.length === 5 ? `${money(totals[4])} ${money(/credit balance of (\$[\d,.]+\d)/.exec(shown)?.[1] ?? '0')}` : '';
  };
  let last = '';
  const settled = await until(read, (now) => { const same = now !== '' && now === last; last = now; return same; }, 20_000, 1_000);
  if (!settled.ok) throw new Error('the Billing page shows no settled Account Summary with a Total row');
  const [owing, held] = settled.last.split(' ');
  return { owing, credit: held };
}

snippet('hero.readAccountSummary', 'Read the Account Summary under the patient\'s billing list: what the account owes in all, and the credit that the patient holds. with: owing, credit (amounts; the step fails on another amount), as, timeoutMs (15000). saves: owing, credit (0.00 for a patient without credit)', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await need(transactions(page), 30_000, 'the window shows no billing list; open the patient\'s Billing page first');
  const wanted = (['owing', 'credit'] as const).filter((key) => optional(args, key) !== '');
  const got = await until(() => account(page), (now) => wanted.every((key) => now[key] === money(optional(args, key))), ms(args, 15_000), 500);
  expectAmount(args, 'owing', got.last.owing, 'what the account owes in the Account Summary');
  expectAmount(args, 'credit', got.last.credit, 'the patient\'s credit');
  return { value: got.last };
});

snippet('hero.printClaim', 'Press Claims and "Print Claim" in one invoice\'s menu, which creates the claim and opens its paper form, and close that form. with: number (the newest invoice when absent), as. saves: claimId, contentType (application/pdf for a form that Hero made)', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const items = await openInvoiceMenu(page, optional(args, 'number'));
  await pressMenuItem(items, 'Claims');
  // Hero opens the form in a new tab, and the tab of a PDF has no page to read, so the proof is the answer that carries the form.
  const printed = page.context().waitForEvent('response', { predicate: (r) => /\/claim\/printManual\/\d+/.test(r.url()), timeout: 60_000 }).catch(() => undefined);
  const tab = page.context().waitForEvent('page', { timeout: 60_000 }).catch(() => undefined);
  await pressMenuItem(items, 'Print Claim');
  const answer = await printed;
  if (!answer) throw new Error('Hero asked for no paper claim form within 60 seconds of the Print Claim press');
  await (await tab)?.close().catch(() => undefined);
  const contentType = (answer.headers()['content-type'] ?? '').split(';')[0];
  if (answer.status() !== 200 || contentType !== 'application/pdf') throw new Error(`Hero answered the paper claim form with HTTP ${answer.status()} and ${contentType || 'no content type'}`);
  // Hero prints an invalid claim too, and says what the claim lacks in a dialog that covers the billing list.
  const sorry = page.locator(`xpath=(//*[contains(text(),"encountered an error")]/ancestor::*[.//*[normalize-space(text())='OK']])[last()]`);
  if (await shows(sorry, 3_000)) {
    const words = squeeze(await sorry.innerText()).replace(/\s*OK$/, '');
    await sorry.locator(`xpath=.//*[normalize-space(text())='OK']`).last().click();
    throw new Error(`Hero printed the claim and called the claim invalid: ${words}`);
  }
  return { value: { claimId: /\/claim\/printManual\/(\d+)/.exec(answer.url())![1], contentType } };
});

snippet('hero.readBillingClaim', 'Read one claim in the billing list, where Hero shows a claim under its invoice. with: claimId, carrier, status, tag (the step fails on another text), as. saves: claimId, carrier, status, tag, amount', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const claim = page.locator(`//transaction-list//claim-summary[.//*[normalize-space(text())='Claim #${word(args, 'claimId')}']]`).first();
  await need(claim, 30_000, `the billing list shows no claim ${word(args, 'claimId')}`);
  const words = (await claim.innerText()).split('\n').map(squeeze).filter(Boolean);
  const [carrier = '', status = '', tag = ''] = (words.find((line) => line.includes('|')) ?? '').split('|').map(squeeze);
  const value = {
    claimId: (words.find((line) => line.startsWith('Claim #')) ?? '').replace('Claim #', ''),
    carrier,
    status,
    tag,
    amount: money(words.find((line) => line.startsWith('$')) ?? ''),
  };
  expectText(args, 'carrier', carrier, 'the claim\'s carrier');
  expectText(args, 'status', status, 'the claim\'s status');
  expectText(args, 'tag', tag, 'the claim\'s tag');
  return { value };
});

snippet('hero.openInvoicePayment', 'Press what the patient or the insurance owes on one invoice, which opens the payment form. with: number (the newest invoice when absent), from (patient or insurance), as. saves: header', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const from = text(args, 'from');
  if (from !== 'patient' && from !== 'insurance') throw new Error('"from" is patient or insurance');
  const row = await invoiceRow(page, optional(args, 'number'));
  await row.locator(`button:has(mat-icon.${from}-ar)`).first().click(); // BillingInvoiceContainer.cs XPathForPatientOwingHeader, XPathForInsuranceOwingHeader
  const header = form(page).locator('.header-text').first();
  await need(header, 30_000, `the press on the ${from} amount opened no payment form`);
  return { value: { header: squeeze(await header.innerText()) } };
});

const field = (page: Page, name: string): Locator => form(page).locator(`[formcontrolname="${name}"]`).first();

snippet('hero.readPaymentForm', 'Read the open payment form: its title, who pays, the payment type and the amount that Hero filled in. with: amount (the step fails on another amount), header, as. saves: header, from, paymentType, amount', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await need(form(page), 30_000, 'Hero shows no open payment form');
  const selected = async (name: string) => squeeze(await field(page, name).locator('.mat-select-value-text, mat-select-trigger').first().innerText({ timeout: 2_000 }).catch(() => ''));
  const value = {
    header: squeeze(await form(page).locator('.header-text').first().innerText()),
    from: (await selected('payer')) || (await selected('policy')),
    paymentType: await selected('paymentType'),
    amount: money(await field(page, 'paymentAmount').locator('input').first().inputValue()),
  };
  expectAmount(args, 'amount', value.amount, 'the payment form\'s amount');
  expectText(args, 'header', value.header, 'the payment form\'s title');
  return { value };
});

async function chooseOption(page: Page, name: string, option: string, what: string): Promise<void> {
  await need(field(page, name), 15_000, `the open billing form has no ${what} field`);
  await field(page, name).locator('mat-select').first().click();
  const options = page.locator('.cdk-overlay-container mat-option');
  const found = await until(async () => (await words(options)).indexOf(option), (index) => index >= 0, 10_000);
  if (!found.ok) {
    const offered = (await words(options)).join(', ');
    await page.keyboard.press('Escape');
    throw new Error(`the ${what} field offers no "${option}"; Hero offers ${offered}`);
  }
  await options.nth(found.last).click();
  await gone(options.first(), 5_000);
}

snippet('hero.chooseFormOption', 'Choose an option in one dropdown of the open billing form, named as Hero\'s page names the field: adjustmentTypeId, adjustByType, paymentType, payer or policy. with: field, option, as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await chooseOption(page, text(args, 'field'), text(args, 'option'), text(args, 'field'));
});

snippet('hero.fillFormAmount', 'Type an amount into one amount field of the open billing form, named as Hero\'s page names the field: paymentAmount, adjustByTypeValue or amount. with: field, amount (20.00), as. saves: amount (as the field shows the amount afterwards)', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const input = field(page, text(args, 'field')).locator('input').first();
  await need(input, 15_000, `the open billing form has no ${text(args, 'field')} field`);
  await input.click({ clickCount: 3 });
  await input.pressSequentially(money(text(args, 'amount')), { delay: 40 });
  // Hero takes the amount into the line items when the field loses the cursor.
  await input.press('Tab');
  await sleep(500);
  return { value: { amount: money(await input.inputValue()) } };
});

snippet('hero.choosePaymentType', 'Choose the payment type in the open payment form, such as Cash or "Insurance Check". with: type, as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await chooseOption(page, 'paymentType', text(args, 'type'), 'payment type');
});

async function credit(page: Page): Promise<string> {
  return (await account(page)).credit;
}

snippet('hero.settleBilling', 'Bring the open Billing page\'s account back to nothing owed and no credit, so that a run starts from a clean account after an earlier run stopped halfway: void every invoice that still owes money, then refund the patient\'s credit in cash, from each provider who holds a part of that credit. with: as. saves: voided (the invoice numbers), refunded (the amount; 0.00 when the patient held no credit)', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await need(transactions(page), 30_000, 'the window shows no billing list; open the patient\'s Billing page first');
  await sleep(2_000);
  const owing = transactions(page).locator('invoice-summary').filter({ has: page.locator('mat-icon.insurance-ar, mat-icon.patient-ar') });
  const voided: string[] = [];
  while ((await owing.count()) > 0) {
    const number = /#(\d+)/.exec(await owing.first().locator('.transaction-name').first().innerText())?.[1] ?? '';
    if (number === '' || voided.includes(number)) throw new Error(`invoice ${number || 'without a number'} still owes money after its void`);
    await pressMenuItem(await openInvoiceMenu(page, number), 'Void Invoice');
    const question = page.locator('.cdk-overlay-pane').filter({ hasText: 'Void this invoice?' }).last();
    await need(question, 15_000, `Hero asked no question before the void of invoice ${number}`);
    await question.locator('button').filter({ hasText: /^\s*Void\s*$/ }).first().click();
    // A void of a part-paid invoice turns what was paid into credit, and Hero asks where that money goes.
    const overpaid = page.locator('.cdk-overlay-pane').filter({ has: page.locator('overpayment-dialog') }).last();
    if (await shows(overpaid, 4_000)) {
      await overpaid.locator('button').filter({ hasText: /^\s*Save\s*$/ }).first().click();
      await gone(overpaid, 30_000);
    }
    const done = await until(async () => (await rowOf(page, number).locator('mat-icon.insurance-ar, mat-icon.patient-ar').count()) === 0, (clear) => clear, 30_000);
    if (!done.ok) throw new Error(`invoice ${number} still owes money after its void`);
    voided.push(number);
    await sleep(1_000);
  }
  const refunded = await credit(page);
  // Hero keeps credit by provider and refuses a refund above what the named provider holds, so each provider is asked in turn.
  let open = false;
  for (let nth = 0; (await credit(page)) !== '0.00'; nth++) {
    if (!open) {
      await page.locator('button.more-button').first().click();
      const items = page.locator('.cdk-overlay-container button.mat-menu-item');
      await need(items.first(), 10_000, 'the More button opened no menu');
      await pressMenuItem(items, 'Credit refund');
      await need(field(page, 'providerId'), 15_000, 'the Credit refund press opened no form');
      await chooseOption(page, 'paymentMethodId', 'Cash', 'payment type');
      open = true;
    }
    await field(page, 'providerId').locator('mat-select').first().click();
    const providers = page.locator('.cdk-overlay-container mat-option');
    await need(providers.first(), 10_000, 'the credit refund form lists no provider');
    if (nth >= (await providers.count())) throw new Error(`the patient still holds a credit of ${await credit(page)}, and no provider in Hero's list holds that credit`);
    await providers.nth(nth).click();
    await gone(providers.first(), 5_000);
    const refund = async (amount: string): Promise<string> => {
      const input = field(page, 'amount').locator('input').first();
      await input.click({ clickCount: 3 });
      await input.pressSequentially(amount, { delay: 40 });
      await input.press('Tab');
      await form(page).locator(`xpath=.//*[contains(@class,'button-row')]//button[normalize-space(.)="Add"]`).last().click();
      const refusal = page.locator('.cdk-overlay-pane').filter({ hasText: 'Cannot add credit refund' }).last();
      const ended = await until(async () => ((await refusal.isVisible()) ? 'refused' : (await form(page).isVisible()) ? '' : 'saved'), (state) => state !== '', 30_000);
      if (ended.last === 'saved') return '';
      if (ended.last === '') throw new Error(`the credit refund of ${amount} stayed open: ${squeeze((await page.locator('mat-error').allInnerTexts()).join(' '))}`);
      const said = squeeze(await refusal.innerText());
      await refusal.locator('button').filter({ hasText: /^\s*OK\s*$/ }).first().click();
      await gone(refusal, 10_000);
      return said;
    };
    const refused = await refund(await credit(page));
    const held = money(/only has a (\$[\d,.]+\d) credit balance/.exec(refused)?.[1] ?? '0');
    if (refused !== '' && held !== '0.00' && (await refund(held)) !== '') throw new Error(`Hero refused the refund of the ${held} that it named: ${refused}`);
    if (refused === '' || held !== '0.00') {
      open = false;
      await need(transactions(page), 30_000, 'Hero showed no billing list after the credit refund');
      await sleep(1_500);
    }
  }
  return { value: { voided, refunded } };
});

snippet('hero.readClaim', 'Open one patient\'s claims in Hero\'s Claims module and read the row of one claim. with: patientId, claimId, patient, clinic, payer, status, tag, date (2027-01-31; the step fails on another text), as. saves: date, patient, clinic, type, payer, status, tag', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await page.goto(`${new URL(page.url()).origin}/#/main/claim/claimManagement/${word(args, 'patientId')}`); // ClaimsModule.cs NavigateToAsync
  const id = `C-${word(args, 'claimId')}`;
  const row = page.locator(`//div[contains(@class,'dojoxGridRow')]//tr[./td[@idx='2' and normalize-space(.)='${id}']]`).first();
  await need(row, 60_000, `the Claims module lists no ${id} for the patient`);
  const cell = async (idx: number) => squeeze(await row.locator(`td[idx="${idx}"]`).first().innerText());
  const value = { date: await cell(1), patient: await cell(3), clinic: await cell(4), type: await cell(5), payer: await cell(6), status: await cell(9), tag: await cell(10) };
  for (const key of ['date', 'patient', 'clinic', 'payer', 'status', 'tag'] as const) expectText(args, key, value[key], `claim ${id}'s ${key}`);
  return { value };
});
