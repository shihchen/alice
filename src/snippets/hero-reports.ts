import { allowed, snippet, text } from './registry.js';
import { need, pageOf, shows, squeeze, until } from './page.js';

type Args = Record<string, unknown>;

const optional = (args: Args, key: string): string => (typeof args[key] === 'string' || typeof args[key] === 'number' ? String(args[key]) : '');

const money = (value: string): string => {
  const digits = value.replace(/[$,\s()]/g, '');
  if (digits === '' || !Number.isFinite(Number(digits))) throw new Error(`"${value}" is not an amount; write 20.00`);
  return Number(digits).toFixed(2);
};

snippet('hero.readPeriodSummaryRow', 'Run Hero\'s Period Summary report for today and read one transaction of its Details section, such as an invoice or a payment that the run made. A payment or a credit is a negative amount. with: heroUrl, kind (Invoice, Payment, Adjustment), number (the transaction\'s number), note (the words after the number, such as Cash), after (a transaction number; a lower or equal number is passed over), patient ("Workflow, Kiki"), provider, clinic, amount (each narrows the search), as. saves: kind, number, note, date, patient, provider, clinic, amount', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await page.goto(`${allowed(text(args, 'heroUrl')).replace(/#.*$/, '').replace(/\/+$/, '')}/reporting/period_summary`); // PeriodSummaryReportModule.php navigateTo
  await need(page.locator(`//*[@class="canned-report-page-container" and .//*[@class="reporting-title-label" and text()="Period Summary"]]`).first(), 60_000, 'Hero showed no Period Summary report within 60 seconds');
  await page.locator(`//button[contains(normalize-space(.),'Run report')]`).first().click();
  const rows = page.locator(`//*[@class="table-caption" and text()="Details"]/..//*[@class="details-table"]//*[@class="table-body"]//*[contains(@class, "data-row")]`);
  const after = optional(args, 'after') === '' ? 0 : Number(optional(args, 'after'));
  const wanted = optional(args, 'amount') === '' ? '' : money(optional(args, 'amount'));
  // Hero draws a negative amount with a class and no minus sign, so the sign is read from the class.
  const read = () => rows.evaluateAll((all) => all.map((row) => Array.from(row.querySelectorAll(':scope > .data-cell')).map((cell) => {
    const words = (cell.textContent ?? '').split(/\s+/).filter(Boolean).join(' ');
    return cell.querySelector('.negative-currency') && words !== '' ? `-${words}` : words;
  })));
  type Row = { kind: string; number: string; note: string; date: string; patient: string; provider: string; clinic: string; amount: string };
  const transactions = async (): Promise<Row[]> => {
    const found: Row[] = [];
    for (const cells of await read()) {
      if (cells.length < 10) continue;
      // PeriodSummaryReportModule.php xpathForDetailsRow: a transaction's first row carries the date, and its later rows carry none; the last of them holds the transaction's total.
      if (cells[0] === '') {
        if (found.length > 0 && cells[9] !== '') found[found.length - 1].amount = money(cells[9]);
        continue;
      }
      const named = /^(.*?) #(\d+)(?:, (.*))?$/.exec(cells[1]);
      found.push({ kind: named?.[1] ?? cells[1], number: named?.[2] ?? '', note: named?.[3] ?? '', date: cells[0], patient: cells[2], provider: cells[5], clinic: cells[6], amount: money(cells[9] === '' ? cells[8] : cells[9]) });
    }
    return found;
  };
  const find = async () =>
    (await transactions()).find((row) => (['kind', 'number', 'note', 'patient', 'provider', 'clinic'] as const).every((key) => optional(args, key) === '' || row[key] === optional(args, key)) && Number(row.number) > after && (wanted === '' || row.amount === wanted));
  const got = await until(find, (row) => row !== undefined, 60_000, 1_000);
  if (!got.last) {
    const shown = (await transactions()).map((row) => `${row.kind} #${row.number}${row.note ? `, ${row.note}` : ''} ${row.amount}`);
    const ask = ['kind', 'number', 'note', 'after', 'patient', 'provider', 'clinic', 'amount'].filter((key) => optional(args, key) !== '').map((key) => `${key} ${optional(args, key)}`).join(', ');
    throw new Error(`the Period Summary report lists no transaction with ${ask}; the report lists ${shown.length === 0 ? 'no transaction' : shown.slice(-8).join('; ')}`);
  }
  return { value: got.last };
});

const camel = (heading: string): string => heading.toLowerCase().replace(/[^a-z0-9]+(.)?/g, (_all, next: string | undefined) => (next ?? '').toUpperCase());

const REPORTS: Record<string, string> = { 'Period Summary': 'period_summary', 'Production Summary': 'production_summary' }; // PeriodSummaryReportModule.php navigateTo

snippet('hero.readReportTotals', 'Run one of Hero\'s financial reports for today and read one row of a totals section, such as the totals of one clinic or of one provider. The totals cover every transaction of the day, so read the row before and after the run\'s own transactions and compare. A payment or a refund is a negative amount. with: heroUrl, report ("Period Summary", which is the default, or "Production Summary"), section (the section\'s caption, such as "Totals by clinic", "Totals by provider of service" or "Production by clinic"), row (the clinic\'s or the provider\'s name), and any column to check by its heading in camel case, such as production, adjustments, payments, overpayments, paymentRefunds, deposits, creditRefunds, as. saves: every column of the row by its heading in camel case', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const report = optional(args, 'report') || 'Period Summary';
  if (!REPORTS[report]) throw new Error(`"report" is one of ${Object.keys(REPORTS).join(', ')}`);
  await page.goto(`${allowed(text(args, 'heroUrl')).replace(/#.*$/, '').replace(/\/+$/, '')}/reporting/${REPORTS[report]}`);
  await need(page.locator(`//*[@class="canned-report-page-container" and .//*[@class="reporting-title-label" and text()="${report}"]]`).first(), 60_000, `Hero showed no ${report} report within 60 seconds`);
  await page.locator(`//button[contains(normalize-space(.),'Run report')]`).first().click();
  const section = text(args, 'section');
  const table = page.locator(`//*[(@class="table-caption" or @class="section-title") and normalize-space(text())="${section.replace(/"/g, '')}"]/following-sibling::*[@class="total-table"][1]`).first(); // PeriodSummaryReportModule.php xpathForTotalsByClinicRows
  const read = () => table.evaluate((root) => {
    const cells = (row: Element, kind: string) => Array.from(row.querySelectorAll(`:scope > .${kind}`)).map((cell) => {
      const words = (cell.textContent ?? '').split(/\s+/).filter(Boolean).join(' ');
      return cell.querySelector('.negative-currency') && words !== '' ? `-${words}` : words;
    });
    const head = root.querySelector(':scope > .data-row');
    return { headings: head ? cells(head, 'heading-cell') : [], rows: Array.from(root.querySelectorAll('.table-body .data-row')).map((row) => cells(row, 'data-cell')) };
  }).catch(() => ({ headings: [] as string[], rows: [] as string[][] }));
  // A day without a transaction at the clinic has no row yet, and every total of that clinic is then nothing.
  const got = await until(read, (now) => now.headings.length > 1, 60_000, 1_000);
  if (!got.ok) throw new Error(`the ${report} report shows no section "${section}"`);
  const row = got.last.rows.find((cells) => cells[0] === text(args, 'row'));
  const value: Record<string, string> = {};
  got.last.headings.slice(1).forEach((heading, i) => { value[camel(heading)] = row && row[i + 1] ? money(row[i + 1]) : '0.00'; });
  const unknown = Object.keys(args).filter((key) => !['heroUrl', 'report', 'section', 'row', 'as'].includes(key) && !(key in value));
  if (unknown.length > 0) throw new Error(`"${section}" has no column ${unknown.join(', ')}; its columns are ${Object.keys(value).join(', ')}`);
  for (const key of Object.keys(value)) {
    if (optional(args, key) !== '' && money(optional(args, key)) !== value[key]) throw new Error(`${text(args, 'row')}'s ${key} in "${section}" is ${value[key]}; the step wants ${money(optional(args, key))}`);
  }
  return { value };
});

snippet('hero.readProductionByDay', 'Open "Production by Day this Month" in the Financial Reports of Hero\'s Reports module and read the report\'s footer: the month\'s number of billed line items and their cost in all. The footer covers every invoice of the month, so read it before and after the run\'s own invoices and compare. with: heroUrl, procedures (a count), cost (an amount; the step fails on another value), as. saves: days (the days with production), procedures, cost', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await page.goto(`${allowed(text(args, 'heroUrl')).replace(/#.*$/, '').replace(/\/?$/, '/')}#/main/reports/reports`); // ReportsModule.php navigateTo
  const group = page.locator('#reports_layout_left, body').first().getByText('Financial Reports', { exact: true }).first();
  await need(group, 60_000, 'Hero showed no Financial Reports group in its Reports module within 60 seconds');
  const report = page.locator('.report-list-row-title').filter({ hasText: /^Production by Day this Month$/ }).first();
  if (!(await shows(report, 2_000))) await group.click();
  await need(report, 15_000, 'the Financial Reports group lists no "Production by Day this Month"');
  await report.click();
  await need(page.locator('[dojoattachpoint="reportName"]').filter({ hasText: 'Production by Day this Month' }).first(), 60_000, 'Hero did not open the Production by Day this Month report within 60 seconds');
  const wanted = { procedures: optional(args, 'procedures'), cost: optional(args, 'cost') === '' ? '' : money(optional(args, 'cost')) };
  const finish = (shown: { days: string; procedures: string; cost: string }) => {
    if (wanted.procedures !== '' && Number(shown.procedures) !== Number(wanted.procedures)) throw new Error(`the report counts ${shown.procedures} line items this month; the step wants ${Number(wanted.procedures)}`);
    if (wanted.cost !== '' && shown.cost !== wanted.cost) throw new Error(`the report's cost this month is ${shown.cost}; the step wants ${wanted.cost}`);
    return { value: shown };
  };
  const read = async () => {
    const cells = (await page.locator('#grid .dataGridFooterRow td').allInnerTexts()).map(squeeze);
    // The footer counts under the first two columns and adds up under Cost; a month without an invoice has an empty footer.
    return { days: cells[0] ?? '', procedures: cells[1] ?? '', cost: cells[3] ? money(cells[3]) : '' };
  };
  // A month without an invoice keeps an empty footer, which reads as nothing billed once the report had time to fill.
  const filled = await until(read, (now) => now.cost !== '', 15_000, 1_000);
  if (!filled.ok) return finish({ days: '0', procedures: '0', cost: '0.00' });
  const got = await until(read, (now) => now.cost !== '' && (wanted.procedures === '' || Number(now.procedures) === Number(wanted.procedures)) && (wanted.cost === '' || now.cost === wanted.cost), 60_000, 1_000);
  return finish(got.last);
});
