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

snippet(
  'make.date',
  'Make a date some days from today, for a step that books or opens a day. with: days (0 is today, 1 is tomorrow). saves: the date as text (2027-01-31)',
  async (_ctx, args) => {
    const days = args.days === undefined ? 0 : Number(args.days);
    if (!Number.isInteger(days)) throw new Error('"days" is a whole number, such as 1 for tomorrow');
    const day = new Date();
    day.setDate(day.getDate() + days);
    return { value: `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}` };
  },
);
