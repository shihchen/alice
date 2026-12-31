import { basename, join } from 'node:path';
import { MAIN } from '../session.js';
import { tool } from './registry.js';

tool({
  name: 'screenshot',
  label: 'Screenshot',
  about: 'Save a screenshot of every test window to this step, with an optional caption.',
  kind: 'text',
  async run({ live, input, fileName }) {
    if (!live.session.hasPage()) throw new Error('no test window is open yet');
    const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, '');
    const shots = await live.session.screenshots((page) => join(live.dir, fileName(page === MAIN ? `shot-${stamp}.png` : `shot-${stamp}.${page}.png`)));
    if (shots.length === 0) throw new Error('no test window gave a screenshot');
    const caption = typeof input.text === 'string' ? input.text.trim() : '';
    return { text: caption === '' ? undefined : caption, files: shots.map((p) => basename(p)) };
  },
});
