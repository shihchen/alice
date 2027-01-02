import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newSession, runner, Stub } from './stub.js';

const invoice = (number: number, insurance: string, patient: string, amount: string) => `
  <transaction-list-collapse-with-claims-and-notes><invoice-summary><div class="transaction-summary-component invoice">
    <div class="transaction-name">Invoice #${number}</div>
    <div class="amounts">${insurance ? `<button class="button"><mat-icon class="insurance-ar">i</mat-icon><span class="button-text">${insurance}</span></button>` : ''}
      ${patient ? `<button class="button" onclick="openPayment()"><mat-icon class="patient-ar">p</mat-icon><span class="button-text">${patient}</span></button>` : ''}</div>
    <div class="clinic-column">Curve Dental</div><div class="patient-column">Kiki Workflow</div><div class="amount-column"><div>${amount}</div></div>
    <button class="menu-button">more</button></div></invoice-summary></transaction-list-collapse-with-claims-and-notes>`;

// Hero lists invoices oldest first, and shows a claim in a row of its own under the invoices.
const BILLING = `
  <transaction-list>${invoice(238, '$20.00', '$15.00', '$35.00')}${invoice(246, '$1,089.60', '', '$1,112.00')}
    <claim-summary><div>Jan 1, 2027</div><div>Claim #35</div><div>Workflow Carrier | Invalid | Open</div><div>$35.00</div></claim-summary>
    <claim-summary><div>Jan 1, 2027</div><div>Claim #38</div><div>Workflow Carrier | Manual | Open</div><div>$112.00</div></claim-summary></transaction-list>
  <div id="formHolder"></div>
  <div class="dojoxGridRow"><table><tr><td idx="0"></td><td idx="1">2027-01-01</td><td idx="2">C-38</td><td idx="3">Kiki Workflow</td><td idx="4">Curve Dental</td><td idx="5">Claim</td><td idx="6">Workflow Carrier</td><td idx="7"></td><td idx="8"></td><td idx="9">Manual</td><td idx="10">Open</td></tr></table></div>
  <script>
    function openPayment() {
      formHolder.innerHTML = '<div class="patient-payment-create-component transaction-edit-page"><span class="header-text">Add patient payment</span>' +
        '<select-field formcontrolname="payer"><mat-select><span class="mat-select-value-text">Kiki Workflow</span></mat-select></select-field>' +
        '<select-field formcontrolname="paymentType"><mat-select style="display:inline-block;width:80px;height:20px" onclick="options.style.display=\\'\\'"><span class="mat-select-value-text" id="chosen"></span></mat-select></select-field>' +
        '<currency-field formcontrolname="paymentAmount"><input value="15.00"></currency-field>' +
        '<mat-error id="problem"></mat-error><div class="button-row"><button>Cancel</button><button onclick="add()">Add</button></div></div>';
    }
    function add() {
      if (chosen.textContent === '') { problem.textContent = 'Payment type is required'; return; }
      formHolder.innerHTML = '';
    }
  </script>
  <div class="cdk-overlay-container"><div id="options" style="display:none"><mat-option onclick="chosen.textContent='Cash'; options.style.display='none'">Cash</mat-option><mat-option>Check</mat-option></div></div>`;

const FORM = `
  <div class="invoice-create-component transaction-edit-page"><div class="line-item-body">
    <div class="line-item-row"><line-item-dotted-name><span>D0120 - Periodic Oral Evaluation</span></line-item-dotted-name></div></div>
    <div class="line-item-footer"><span class="currency-label">$28.00</span><span class="currency-label">$7.00</span><span class="currency-label">$35.00</span><span class="currency-label">$35.00</span></div></div>`;

const cell = (amount: string) => (amount.startsWith('-') ? `<span class="currency-label negative-currency">${amount.slice(1)}</span>` : amount);
const row = (details: string, share: string, total: string, date = 'Jan 01, 2027') => `<div class="data-row"><div class="data-cell date-cell">${date}</div><div class="data-cell">${details}</div><div class="data-cell">${date ? 'Workflow, Kiki' : ''}</div>
  <div class="data-cell"></div><div class="data-cell">Dr. Training Doctor</div><div class="data-cell">${date ? 'Dr. Training Doctor' : 'Dr. Second'}</div><div class="data-cell">Curve Dental</div><div class="data-cell">Curve Dental</div><div class="data-cell">${cell(share)}</div><div class="data-cell">${cell(total)}</div></div>`;

// Hero splits a transaction of two providers over two rows; the second row has no date and holds the total.
const REPORT = `
  <div class="canned-report-page-container"><span class="reporting-title-label">Period Summary</span><button onclick="body.style.display=''">Run report</button></div>
  <div><div class="table-caption">Details</div><div class="details-table"><div class="table-body" id="body" style="display:none">
    ${row('Payment #244, Cash', '-$7.00', '-$7.00')}${row('Invoice #246', '$35.00', '')}${row('', '$77.00', '$112.00', '')}${row('Invoice #2461', '$9.00', '$9.00')}
    ${row('Payment #247, Cash', '-$22.40', '-$22.40')}${row('Payment refund #249, Cash', '$22.40', '$22.40')}${row('Payment #248, Insurance Check', '-$89.60', '-$89.60')}</div></div></div>`;


// A billing page with a memory: two invoices, one part paid, and credit held by the second provider in Hero's list.
const LEDGER = `
  <button id="unfold" onclick="state.unfolded = true; draw()"><mat-icon>unfold_more</mat-icon></button>
  <button class="transaction-button"><mat-icon>add_circle</mat-icon> Invoice</button>
  <button class="transaction-dropdown-button" onclick="menu(['Patient account payment', 'Insurance account payment'])"><mat-icon>add_circle</mat-icon> Account payment <mat-icon>arrow_drop_down</mat-icon></button>
  <button class="more-button" onclick="menu(['Credit refund', 'Claim'])"><mat-icon>more_horiz</mat-icon></button>
  <transaction-list id="list"></transaction-list>
  <div id="formHolder"></div>
  <div><div><div><span>Account Summary</span></div><div id="summary"></div></div></div>
  <div class="cdk-overlay-container" id="overlay"></div>
  <script>
    const state = { unfolded: false, pressed: '', invoices: [{ n: 300, owing: 40, paid: 0 }, { n: 305, owing: 10, paid: 25 }], credit: { 'Workflow DentistB': 0, 'Dr. Training Doctor': 20 } };
    const dollars = (n) => '$' + n.toFixed(2);
    const total = () => Object.values(state.credit).reduce((a, b) => a + b, 0);
    const line = (tag, name, details, amount, balance, extra) => '<' + tag + '><div class="transaction-summary-component"><div class="transaction-type-column"><div class="transaction-name">' + name + '</div></div><div class="details-column">' + details + '</div><div class="amount-column">' + amount + '</div><div class="running-balance-column">' + balance + '</div>' + (extra || '') + '</div></' + tag + '>';
    function draw() {
      const owing = state.invoices.reduce((a, i) => a + i.owing, 0);
      list.innerHTML = state.invoices.map((i) => line('invoice-summary', 'Invoice #' + i.n, i.void ? '<mat-icon>not_interested</mat-icon> Void' : i.owing ? '<button><mat-icon class="patient-ar">p</mat-icon><span class="button-text">' + dollars(i.owing) + '</span></button>' : 'Paid', i.void ? '' : dollars(i.owing + i.paid), dollars(owing), '<button class="menu-button" onclick="menu([\\'Edit\\', \\'Void Invoice\\'], ' + i.n + ')">more</button>')).join('')
        + (state.unfolded ? line('adjustment-summary', 'Adjustment #301', 'Credit Adjustment', '($5.00)', '$40.00') + line('payment-summary', 'Patient payment #306', '<mat-icon>not_interested</mat-icon> Void | Ponyo Workflow | Visa', '', '$50.00', '<button class="menu-button" onclick="menu([\\'Edit\\', \\'Void Payment\\'])">more</button>') : '');
      summary.textContent = 'Account Holder ' + dollars(owing) + ' $0.00 $0.00 $0.00 ' + dollars(owing) + ' Other Insurance $0.00 $0.00 $0.00 $0.00 $0.00 Total ' + dollars(owing) + ' $0.00 $0.00 $0.00 ' + dollars(owing) + (total() ? ' Ponyo has a credit balance of ' + dollars(total()) : '');
    }
    function menu(items, invoice) {
      overlay.innerHTML = items.map((item) => '<button class="mat-menu-item"><mat-icon>add_circle</mat-icon> ' + item + '</button>').join('');
      overlay.querySelectorAll('button').forEach((b, i) => b.onclick = () => { overlay.innerHTML = ''; state.pressed = items[i]; if (items[i] === 'Void Invoice') ask(invoice); if (items[i] === 'Credit refund') refundForm(); });
    }
    function ask(n) {
      overlay.innerHTML = '<div class="cdk-overlay-pane"><h1>Void this invoice?</h1><p>This action cannot be undone.</p><button>Cancel</button><button id="doVoid">Void</button></div>';
      doVoid.onclick = () => {
        const invoice = state.invoices.find((i) => i.n === n);
        invoice.owing = 0; invoice.void = true; draw();
        if (!invoice.paid) { overlay.innerHTML = ''; return; }
        overlay.innerHTML = '<div class="cdk-overlay-pane"><overpayment-dialog><h1>Overpayment</h1><p class="dialog-subtitle">One or more line items were overpaid by a total of ' + dollars(invoice.paid) + '.</p><mat-radio-button class="mat-radio-checked"><label> Save as credit </label></mat-radio-button><mat-radio-button onclick="document.querySelectorAll(\\'mat-radio-button\\').forEach((b) => b.className = \\'\\'); this.className = \\'mat-radio-checked\\'"><label> Refund to Responsible Party </label></mat-radio-button><button>Cancel</button><button id="saveOver">Save</button></overpayment-dialog></div>';
        saveOver.onclick = () => { if (document.querySelector('.mat-radio-checked').textContent.includes('credit')) state.credit['Workflow DentistB'] += invoice.paid; invoice.paid = 0; overlay.innerHTML = ''; draw(); };
      };
    }
    const select = (name, options) => '<select-field formcontrolname="' + name + '"><mat-select style="display:inline-block;width:90px;height:20px" onclick="pick(this, ' + JSON.stringify(options).replace(/"/g, '&quot;') + ')"><span class="mat-select-value-text"></span></mat-select></select-field>';
    function pick(field, options) {
      overlay.innerHTML = options.map((o) => '<mat-option><identity-icon>' + o.split(' ').map((w) => w[0]).join('') + '</identity-icon> ' + o + '</mat-option>').join('');
      overlay.querySelectorAll('mat-option').forEach((o, i) => o.onclick = () => { field.firstChild.textContent = options[i]; overlay.innerHTML = ''; });
    }
    function refundForm() {
      formHolder.innerHTML = '<div class="transaction-edit-page"><span class="header-text">Add credit refund</span>' + select('providerId', Object.keys(state.credit)) + select('paymentMethodId', ['Visa', 'Cash'])
        + '<currency-field formcontrolname="amount"><input></currency-field><div class="button-row"><button>Cancel</button><button id="addRefund">Add</button></div></div>';
      addRefund.onclick = () => {
        const provider = formHolder.querySelector('[formcontrolname=providerId] .mat-select-value-text').textContent, amount = Number(formHolder.querySelector('input').value);
        if (amount > state.credit[provider]) { overlay.innerHTML = '<div class="cdk-overlay-pane"><h1>Cannot add credit refund</h1><p>Cannot add credit refund of ' + dollars(amount) + ' as this account only has a ' + dollars(state.credit[provider]) + ' credit balance on file with ' + provider + '.</p><button onclick="overlay.innerHTML = \\'\\'">OK</button></div>'; return; }
        state.credit[provider] -= amount; formHolder.innerHTML = ''; draw();
      };
    }
    draw();
  </script>`;

const totals = (caption: string, kind: string, headings: string[], rows: string[][]) => `<div class="${kind}">${caption}</div><div class="total-table"><div class="data-row">${headings.map((h) => `<div class="heading-cell">${h}</div>`).join('')}</div>
  <div class="table-body">${rows.map((cells) => `<div class="data-row">${cells.map((c) => `<div class="data-cell">${cell(c)}</div>`).join('')}</div>`).join('')}</div></div>`;
const canned = (title: string, tables: string) => `<div class="canned-report-page-container"><span class="reporting-title-label">${title}</span><button onclick="body.style.display=''">Run report</button></div><div id="body" style="display:none">${tables}</div>`;
const PERIOD_TOTALS = canned('Period Summary', totals('Totals by clinic', 'table-caption', ['Clinic', 'Production', 'Payments', 'Credit refunds'], [['Curve Dental', '$1,882.00', '-$809.00', '-$100.00'], ['Second Clinic', '$35.00', '-$85.00', '$0.00']]));
const PRODUCTION = canned('Production Summary', totals('Production by provider of service', 'section-title', ['Provider of service', 'Production'], [['Dr. Training Doctor', '$1,064.00']]) + totals('Production by clinic', 'section-title', ['Clinic', 'Production'], [['Curve Dental', '$994.00']]));
const BY_DAY = `<div id="reports_layout_left"><div onclick="reports.style.display=''">Financial Reports</div><div id="reports" style="display:none"><span class="report-list-row-title">Production by Day this Month</span><span>X</span></div></div>
  <span dojoattachpoint="reportName" id="shownReport"></span><div id="grid"><table><tr class="dataGridRow dataGridHeaderRow"><td>Billing Date</td><td>Procedure Name</td><td>Procedure Code</td><td>Cost</td></tr></table><table><tr class="dataGridRow dataGridFooterRow" id="footer"></tr></table></div>
  <script>document.querySelector('.report-list-row-title').onclick = () => { shownReport.textContent = 'Production by Day this Month'; footer.innerHTML = '<td>2</td><td>25</td><td></td><td>$1,211.00</td>'; };</script>`;

vi.setConfig({ testTimeout: 30_000 });

let stub: Stub;
const session = newSession();
const run = runner(session);
const failure = (p: Promise<unknown>) => p.then(() => 'no failure', (e: Error) => e.message);

beforeAll(async () => {
  stub = await Stub.start((r) => ({ html: r.path === '/form/' ? FORM : r.path === '/reporting/period_summary' ? REPORT : r.path === '/totals/reporting/period_summary' ? PERIOD_TOTALS : r.path === '/reporting/production_summary' ? PRODUCTION : r.path === '/ledger/' ? LEDGER : r.path === '/reports/' ? BY_DAY : BILLING }));
});
afterAll(async () => {
  await session.close();
  await stub.stop();
});

describe('Hero billing snippets', () => {
  it('splits a charge between the plan and the patient', async () => {
    expect((await run('make.insuranceSplit', { total: '35.00', percent: 80, deductible: 10 })).value).toEqual({ insurance: '20.00', patient: '15.00' });
    expect((await run('make.insuranceSplit', { total: '$112.00', percent: 80 })).value).toEqual({ insurance: '89.60', patient: '22.40' });
    expect((await run('make.insuranceSplit', { total: '1.15', percent: 50 })).value).toEqual({ insurance: '0.58', patient: '0.57' });
  });

  it('reads the invoice form and fails on another split or a missing line item', async () => {
    await run('web.open', { url: `${stub.url}/form/` });
    expect((await run('hero.readInvoiceForm', { lineItems: ['D0120'], insurance: '28', total: '35.00' })).value).toMatchObject({ count: 1, insurance: '28.00', patient: '7.00', total: '35.00', owing: '35.00' });
    expect(await failure(run('hero.readInvoiceForm', { insurance: '20.00' }))).toBe('the invoice form\'s insurance total is 28.00; the step wants 20.00');
    expect(await failure(run('hero.readInvoiceForm', { lineItems: ['D1110'] }))).toBe('the Add invoice form shows no D1110; the form shows D0120 - Periodic Oral Evaluation');
  });

  it('takes the highest number as the newest invoice and reads a missing owing button as nothing owed', async () => {
    await run('web.open', { url: `${stub.url}/` });
    await run('hero.openBilling', { patientId: '223' });
    expect((await run('hero.readInvoice')).value).toEqual({ number: '246', insurance: '1089.60', patient: '0.00', amount: '1112.00', clinic: 'Curve Dental', patientName: 'Kiki Workflow' });
    expect((await run('hero.readInvoice', { number: '238', patient: '15.00' })).value.insurance).toBe('20.00');
    expect(await failure(run('hero.readInvoice', { number: '238', patient: '0.00', timeoutMs: 300 }))).toBe('invoice 238\'s patient owing is 15.00; the step wants 0.00');
  });

  it('reads a claim by its own number in the billing list and in the Claims module', async () => {
    await run('web.open', { url: `${stub.url}/` });
    expect((await run('hero.readBillingClaim', { claimId: '38', status: 'Manual', tag: 'Open' })).value).toEqual({ claimId: '38', carrier: 'Workflow Carrier', status: 'Manual', tag: 'Open', amount: '112.00' });
    expect(await failure(run('hero.readBillingClaim', { claimId: '35', status: 'Manual' }))).toBe('the claim\'s status is Invalid; the step wants Manual');
    expect((await run('hero.readClaim', { patientId: '223', claimId: '38', clinic: 'Curve Dental', status: 'Manual' })).value).toMatchObject({ date: '2027-01-01', payer: 'Workflow Carrier', tag: 'Open' });
    expect(await failure(run('hero.readClaim', { patientId: '223', claimId: '38', status: 'Sent' }))).toBe('claim C-38\'s status is Manual; the step wants Sent');
  });

  it('takes a payment: the form holds what is owed, and Add closes the form once a payment type is chosen', async () => {
    await run('web.open', { url: `${stub.url}/` });
    expect((await run('hero.openInvoicePayment', { number: '238', from: 'patient' })).value.header).toBe('Add patient payment');
    expect((await run('hero.readPaymentForm', { amount: '15.00' })).value).toEqual({ header: 'Add patient payment', from: 'Kiki Workflow', paymentType: '', amount: '15.00' });
    expect(await failure(run('hero.choosePaymentType', { type: 'Bitcoin' }))).toBe('the payment type field offers no "Bitcoin"; Hero offers Cash, Check');
    await run('hero.choosePaymentType', { type: 'Cash' });
    await run('hero.submitTransaction');
    expect(await failure(run('hero.readPaymentForm'))).toBe('Hero shows no open payment form');
  }, 90_000);

  it('finds a report transaction by kind, number and signed amount, and adds up a transaction of two providers', async () => {
    const found = await run('hero.readPeriodSummaryRow', { heroUrl: stub.url, kind: 'Payment', note: 'Cash', after: '246', amount: '-22.40' });
    expect(found.value).toEqual({ kind: 'Payment', number: '247', note: 'Cash', date: 'Jan 01, 2027', patient: 'Workflow, Kiki', provider: 'Dr. Training Doctor', clinic: 'Curve Dental', amount: '-22.40' });
    expect((await run('hero.readPeriodSummaryRow', { heroUrl: stub.url, kind: 'Invoice', number: '246' })).value.amount).toBe('112.00');
    expect((await run('hero.readPeriodSummaryRow', { heroUrl: stub.url, kind: 'Payment refund' })).value).toMatchObject({ number: '249', amount: '22.40' });
  });

  it('tells a new invoice from the old ones by the number read before', async () => {
    await run('web.open', { url: `${stub.url}/` });
    expect((await run('hero.readLastInvoiceNumber')).value).toEqual({ number: '246' });
    expect((await run('hero.readInvoice', { after: '238' })).value.number).toBe('246');
    expect(await failure(run('hero.readInvoice', { after: '246' }))).toBe('the billing list shows no invoice above number 246; the newest is 246');
  }, 60_000);
  it('adds up signed amounts in whole cents', async () => {
    expect((await run('make.sum', { amounts: ['112.00', '10', '-5.00', '0.1', '0.2'] })).value).toBe('117.30');
    expect(await failure(run('make.sum', { amounts: ['ten'] }))).toBe('"ten" is not an amount; write 20.00 or -5.00');
  });

  it('reads a row under an invoice once the list is unfolded, with a bracketed amount as negative and without icon words', async () => {
    await run('web.open', { url: `${stub.url}/ledger/` });
    expect((await run('hero.readTransaction', { kind: 'Adjustment', after: '300', details: 'Credit Adjustment', amount: '-5.00', balance: '40.00' })).value).toEqual({ kind: 'Adjustment', number: '301', details: 'Credit Adjustment', amount: '-5.00', balance: '40.00' });
    expect((await run('hero.readTransaction', { kind: 'Patient payment', number: '306' })).value).toMatchObject({ details: 'Void | Ponyo Workflow | Visa', amount: '' });
    expect(await failure(run('hero.readTransaction', { kind: 'Adjustment', after: '301', timeoutMs: 300 }))).toContain('the billing list shows no Adjustment above number 301; the list shows Invoice #300, Invoice #305, Adjustment #301, Patient payment #306');
    expect(await failure(run('hero.readTransaction', { kind: 'Adjustment', amount: '5.00' }))).toBe('Adjustment #301\'s amount is -5.00; the step wants 5.00');
  }, 90_000);

  it('presses a row\'s menu item and a page button\'s menu item by their words', async () => {
    await run('web.open', { url: `${stub.url}/ledger/` });
    await run('hero.pressTransactionMenu', { kind: 'Patient payment', number: '306', item: 'Void Payment' });
    const page = await session.page();
    expect(await page.evaluate('state.pressed')).toBe('Void Payment');
    await run('hero.pressBillingButton', { button: 'Account payment', item: 'Patient account payment' });
    expect(await page.evaluate('state.pressed')).toBe('Patient account payment');
    expect(await failure(run('hero.pressBillingButton', { button: 'More', item: 'Refund' }))).toBe('the menu offers no "Refund"; the menu offers Credit refund, Claim');
  }, 90_000);

  it('voids a paid invoice through the question and the Overpayment dialog, and reads the credit that the void leaves', async () => {
    await run('web.open', { url: `${stub.url}/ledger/` });
    expect((await run('hero.readAccountSummary', { owing: '50.00', credit: '20.00' })).value).toEqual({ owing: '50.00', credit: '20.00' });
    await run('hero.pressInvoiceMenu', { number: '305', item: 'Void Invoice' });
    expect((await run('hero.answerBillingQuestion', { question: 'Void this invoice?', button: 'Void' })).value.asked).toContain('cannot be undone');
    expect(await failure(run('hero.answerOverpayment', { amount: '15.00' }))).toBe('the overpaid amount in Hero\'s dialog is 25.00; the step wants 15.00');
    expect((await run('hero.answerOverpayment', { amount: '25.00' })).value).toEqual({ amount: '25.00', option: 'Save as credit' });
    expect((await run('hero.readAccountSummary')).value).toEqual({ owing: '40.00', credit: '45.00' });
    expect((await run('hero.readTransaction', { kind: 'Invoice', number: '305' })).value.details).toBe('Void');
    expect(await failure(run('hero.readAccountSummary', { credit: '0.00', timeoutMs: 300 }))).toBe('the patient\'s credit is 45.00; the step wants 0.00');
  }, 90_000);

  it('settles an account: voids each invoice that owes and refunds the credit from each provider who holds a part', async () => {
    await run('web.open', { url: `${stub.url}/ledger/` });
    expect((await run('hero.settleBilling')).value).toEqual({ voided: ['300', '305'], refunded: '45.00' });
    expect((await run('hero.readAccountSummary')).value).toEqual({ owing: '0.00', credit: '0.00' });
    expect((await run('hero.settleBilling')).value).toEqual({ voided: [], refunded: '0.00' });
  }, 120_000);

  it('reads a totals row of either report by its headings, with a missing row as nothing', async () => {
    expect((await run('hero.readReportTotals', { heroUrl: `${stub.url}/totals`, section: 'Totals by clinic', row: 'Curve Dental', production: '1882.00' })).value).toEqual({ production: '1882.00', payments: '-809.00', creditRefunds: '-100.00' });
    expect((await run('hero.readReportTotals', { heroUrl: `${stub.url}/totals`, section: 'Totals by clinic', row: 'Third Clinic' })).value).toEqual({ production: '0.00', payments: '0.00', creditRefunds: '0.00' });
    expect((await run('hero.readReportTotals', { heroUrl: stub.url, report: 'Production Summary', section: 'Production by clinic', row: 'Curve Dental' })).value).toEqual({ production: '994.00' });
    expect(await failure(run('hero.readReportTotals', { heroUrl: `${stub.url}/totals`, section: 'Totals by clinic', row: 'Second Clinic', payments: '85.00' }))).toBe('Second Clinic\'s payments in "Totals by clinic" is -85.00; the step wants 85.00');
  }, 90_000);

  it('reads the month\'s line items and cost from the footer of Production by Day', async () => {
    expect((await run('hero.readProductionByDay', { heroUrl: `${stub.url}/reports`, procedures: '25.00', cost: '1211.00' })).value).toEqual({ days: '2', procedures: '25', cost: '1211.00' });
    expect(await failure(run('hero.readReportTotals', { heroUrl: `${stub.url}/totals`, section: 'Totals by clinic', row: 'Curve Dental', deposit: '60.00' }))).toBe('"Totals by clinic" has no column deposit; its columns are production, payments, creditRefunds');
  }, 90_000);
});
