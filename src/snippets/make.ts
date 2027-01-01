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
