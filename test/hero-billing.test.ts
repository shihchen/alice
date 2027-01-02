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

vi.setConfig({ testTimeout: 30_000 });

let stub: Stub;
const session = newSession();
const run = runner(session);
const failure = (p: Promise<unknown>) => p.then(() => 'no failure', (e: Error) => e.message);

beforeAll(async () => {
  stub = await Stub.start((r) => ({ html: r.path === '/form/' ? FORM : r.path === '/reporting/period_summary' ? REPORT : BILLING }));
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
});
