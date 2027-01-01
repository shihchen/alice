import { describe, levelsBetween, probedPages, readSound, type SoundReading } from '../snippets/sound.js';
import { tool } from './registry.js';

const before = new WeakMap<object, Map<string, SoundReading>>();

tool({
  name: 'sound',
  label: 'Sound',
  about: 'Measure the call sound in each window that suntory.soundProbe made ready, from the start to the end of this step.',
  kind: 'switch',
  async beforeStep({ live }) {
    const readings = new Map<string, SoundReading>();
    before.set(live, readings);
    for (const [name, page] of probedPages(live.session)) readings.set(name, await readSound(page).catch(() => ({ tapped: false })));
  },
  async afterStep({ live, fileName }) {
    const pages = probedPages(live.session);
    if (pages.size === 0) return { summary: 'no window is ready to measure sound; add a suntory.soundProbe step before Suntory opens' };
    const lines: string[] = [];
    const all: Record<string, unknown> = {};
    for (const [name, page] of pages) {
      const after = await readSound(page).catch((): SoundReading => ({ tapped: false }));
      const levels = levelsBetween(before.get(live)?.get(name) ?? { tapped: false }, after);
      all[name] = levels ?? null;
      lines.push(levels ? `${name}: hears ${describe(levels.inbound)}, sends ${describe(levels.outbound)}` : `${name}: no call`);
    }
    const file = fileName('sound.json');
    live.log.saveText(file, JSON.stringify(all, null, 1));
    return { files: [file], summary: lines.join('; ') };
  },
});
