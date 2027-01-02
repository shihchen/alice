import { allowed, snippet, text } from './registry.js';
import { need, pageOf, squeeze, until } from './page.js';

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
