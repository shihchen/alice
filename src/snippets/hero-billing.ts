import type { Locator, Page } from 'playwright';
import { snippet, text } from './registry.js';
import { gone, list, ms, need, pageOf, shows, sleep, squeeze, until, word } from './page.js';

type Args = Record<string, unknown>;

const optional = (args: Args, key: string): string => (typeof args[key] === 'string' || typeof args[key] === 'number' ? String(args[key]) : '');

// "$1,020.50" on the page and 1020.5 in a step name one amount.
function money(value: string): string {
  const digits = value.replace(/[$,\s]/g, '');
  if (digits === '' || !Number.isFinite(Number(digits))) throw new Error(`"${value}" is not an amount; write 20.00`);
  return Number(digits).toFixed(2);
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

snippet('hero.startInvoice', 'Press Invoice on the patient\'s Billing page, which opens an empty Add invoice form with the Line item selector. with: as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await need(transactions(page), 30_000, 'the window shows no billing list; open the patient\'s Billing page first');
  await page.locator('button').filter({ hasText: /^\s*(add_circle\s*)?Invoice\s*$/ }).first().click();
  await need(page.locator('.invoice-create-component').first(), 30_000, 'the Invoice press opened no Add invoice form');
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

snippet('hero.submitTransaction', 'Press the button that saves the open billing form, such as Add on an invoice or a payment, and wait until the form closes. with: button (Add), as', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const button = optional(args, 'button') || 'Add';
  await need(form(page), 30_000, 'Hero shows no open billing form');
  const press = form(page).locator(`xpath=.//*[contains(@class,'button-row')]//button[normalize-space(.)="${button.replace(/"/g, '')}"]`).last(); // BillingTransactionForm.cs XPathForButton
  await need(press, 15_000, `the billing form shows no ${button} button`);
  await press.click();
  if (!(await gone(form(page), 30_000))) {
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

async function pressMenuItem(items: Locator, item: string): Promise<void> {
  const target = items.filter({ hasText: new RegExp(`^\\s*${item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`) }).first();
  if (!(await shows(target, 10_000))) throw new Error(`the invoice menu offers no "${item}"; the menu offers ${(await items.allInnerTexts()).map(squeeze).join(', ')}`);
  await target.click();
}

snippet('hero.pressInvoiceMenu', 'Open one invoice\'s menu in the billing list and press an item, such as "Add Adjustment" or "Void Invoice"; "then" presses an item of the submenu that opens, such as Claims then "Batch Claim". with: number (the newest invoice when absent), item, then, as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const items = await openInvoiceMenu(page, optional(args, 'number'));
  await pressMenuItem(items, text(args, 'item'));
  if (optional(args, 'then') !== '') await pressMenuItem(items, text(args, 'then'));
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
  const wanted = options.filter({ hasText: new RegExp(`^\\s*${option.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`) }).first();
  if (!(await shows(wanted, 10_000))) {
    const offered = (await options.allInnerTexts()).map(squeeze).join(', ');
    await page.keyboard.press('Escape');
    throw new Error(`the ${what} field offers no "${option}"; Hero offers ${offered}`);
  }
  await wanted.click();
  await gone(options.first(), 5_000);
}

snippet('hero.chooseFormOption', 'Choose an option in one dropdown of the open billing form, named as Hero\'s page names the field: adjustmentTypeId, adjustByType, paymentType, payer or policy. with: field, option, as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await chooseOption(page, text(args, 'field'), text(args, 'option'), text(args, 'field'));
});

snippet('hero.fillFormAmount', 'Type an amount into one amount field of the open billing form, named as Hero\'s page names the field: paymentAmount, adjustByTypeValue or amount. with: field, amount (20.00), as. saves: amount (as the field shows the amount afterwards). unproven', async (ctx, args) => {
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
