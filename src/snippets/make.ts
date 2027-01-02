import { randomBytes } from 'node:crypto';
import { snippet } from './registry.js';

snippet(
  'make.name',
  'Make a short name that no earlier run used, for a record that the run creates. with: prefix (alice). saves: the name as text',
  async (_ctx, args) => {
    const prefix = typeof args.prefix === 'string' && args.prefix !== '' ? args.prefix : 'alice';
    if (!/^[A-Za-z0-9_-]+$/.test(prefix)) throw new Error('"prefix" takes letters, digits, dashes and underscores');
    return { value: `${prefix}-${randomBytes(4).toString('hex')}` };
  },
);

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

snippet(
  'make.date',
  'Make a date for a step that books or opens a day. with: days (0 is today, 1 is tomorrow), weekday (the next such day after today, such as Tuesday), from (a date to count "days" from, in place of today). saves: the date as text (2027-01-31)',
  async (_ctx, args) => {
    const days = args.days === undefined ? 0 : Number(args.days);
    if (!Number.isInteger(days)) throw new Error('"days" is a whole number, such as 1 for tomorrow');
    let day = new Date();
    if (args.from !== undefined) {
      const from = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(args.from));
      if (!from) throw new Error('"from" is a date, written as 2027-01-31');
      day = new Date(Number(from[1]), Number(from[2]) - 1, Number(from[3]));
    }
    if (args.weekday !== undefined) {
      const wanted = WEEKDAYS.indexOf(String(args.weekday));
      if (wanted < 0) throw new Error(`"weekday" is one of ${WEEKDAYS.join(', ')}`);
      do day.setDate(day.getDate() + 1);
      while (day.getDay() !== wanted);
    }
    day.setDate(day.getDate() + days);
    return { value: `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}` };
  },
);

snippet('make.sum', 'Add up amounts for a step that checks a balance, such as an invoice total plus a debit adjustment minus a payment. with: amounts (a list such as ["112.00", "10.00", "-5.00"]). saves: the sum as text (117.00)', async (_ctx, args) => {
  if (!Array.isArray(args.amounts) || args.amounts.length === 0) throw new Error('"amounts" is a list of amounts, such as ["112.00", "-5.00"]');
  // Whole cents keep 0.1 + 0.2 from adding up to 0.30000000000000004.
  const cents = args.amounts.map((amount) => {
    const value = Number(String(amount).replace(/[$,\s]/g, ''));
    if (!Number.isFinite(value)) throw new Error(`"${String(amount)}" is not an amount; write 20.00 or -5.00`);
    return Math.round(value * 100);
  });
  return { value: (cents.reduce((a, b) => a + b, 0) / 100).toFixed(2) };
});

snippet('make.insuranceSplit', 'Work out what an insurance plan pays and what the patient pays on one charge: the plan pays its percent of the charge that is left after the deductible. with: total (35.00), percent (80), deductible (10; 0 when absent). saves: insurance, patient (amounts such as 20.00)', async (_ctx, args) => {
  const number = (key: string, fallback?: number): number => {
    const value = args[key] === undefined && fallback !== undefined ? fallback : Number(String(args[key]).replace(/[$,\s]/g, ''));
    if (!Number.isFinite(value) || value < 0) throw new Error(`"${key}" must be an amount such as 35.00`);
    return value;
  };
  // Whole cents keep a half cent from falling the wrong way, as 1.15 at 50 percent does in fractions.
  const cents = (amount: number): number => Math.round(amount * 100);
  const total = cents(number('total'));
  const insurance = Math.round((Math.max(0, total - cents(number('deductible', 0))) * number('percent')) / 100);
  return { value: { insurance: (insurance / 100).toFixed(2), patient: ((total - insurance) / 100).toFixed(2) } };
});
