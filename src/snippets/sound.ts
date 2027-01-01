import type { Page } from 'playwright';
import type { Session } from '../session.js';
import { pageName, snippet } from './registry.js';
import { ms, pageOf, sleep } from './page.js';

// WebRtcAudioProbe.cs TapScript: the softphone builds its connection while the page loads, so a tap put in later misses it.
// A proxy, and not the C# wrapper function, because a class that extends RTCPeerConnection loses its own methods under the wrapper.
const TAP = `(() => {
  if (window.__cphPcTap || !window.RTCPeerConnection) return;
  window.__cphPcs = [];
  window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
    construct(target, args, newTarget) { const pc = Reflect.construct(target, args, newTarget); window.__cphPcs.push(pc); return pc; },
  });
  window.__cphPcTap = true;
})();`;

// WebRtcAudioProbe.cs ReadScript, plus the energy of the sent sound, which only the media-source row holds.
const READ = `(async () => {
  if (!window.__cphPcTap) return null;
  const out = [];
  for (const [index, pc] of window.__cphPcs.entries()) {
    if (pc.connectionState === 'closed') continue;
    const rows = [];
    (await pc.getStats()).forEach((r) => {
      if (r.kind !== 'audio' || !['inbound-rtp', 'outbound-rtp', 'media-source'].includes(r.type)) return;
      rows.push({ id: r.id, type: r.type, energy: r.totalAudioEnergy || 0, seconds: r.totalSamplesDuration || 0, bytes: r.bytesReceived || r.bytesSent || 0 });
    });
    out.push({ index, state: pc.connectionState, rows });
  }
  return out;
})()`;

interface Row {
  id: string;
  type: string;
  energy: number;
  seconds: number;
  bytes: number;
}

export interface SoundReading {
  tapped: boolean;
  connections: Array<{ key: string; state: string; rows: Row[] }>;
}

export interface SoundLevels {
  inbound: number | null;
  outbound: number | null;
  inboundBytes: number;
  outboundBytes: number;
}

// The session keeps its windows private, so the probe remembers each window that it was put into.
const probed = new WeakMap<Session, Map<string, Page>>();

export const probedPages = (session: Session): Map<string, Page> => probed.get(session) ?? new Map();

export const NOTHING: SoundReading = { tapped: false, connections: [] };

// A page that hangs answers no script, and a reading must never hold up the run.
const within = <T>(work: Promise<T>, timeoutMs: number): Promise<T> => {
  let timer: NodeJS.Timeout;
  return Promise.race([work, new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error(`the window did not answer within ${timeoutMs / 1000} seconds`)), timeoutMs)))]).finally(() => clearTimeout(timer));
};

export async function readSound(page: Page): Promise<SoundReading> {
  const out: SoundReading = { tapped: false, connections: [] };
  const frames = page.frames();
  const read = await within(Promise.all(frames.map((f) => f.evaluate(READ).catch((e: Error) => (f === page.mainFrame() ? Promise.reject(e) : null)))), 5_000);
  (read as Array<Array<{ index: number; state: string; rows: Row[] }> | null>).forEach((found, i) => {
    if (found === null) return;
    out.tapped = true;
    for (const c of found) out.connections.push({ key: `${i}/${c.index}`, state: c.state, rows: c.rows });
  });
  return out;
}

const up = (r: SoundReading) => r.connections.filter((c) => c.state === 'connected');

export const holdsCall = (r: SoundReading): boolean => up(r).length > 0;

// A level is the average loudness over the time between two readings: 0 is silence, 1 is the loudest sound.
// Each track is compared with itself, because a track that ends takes its counters away and a new one starts from zero.
export function levelsBetween(before: SoundReading, after: SoundReading): SoundLevels | undefined {
  if (!holdsCall(after)) return undefined;
  const levels: SoundLevels = { inbound: null, outbound: null, inboundBytes: 0, outboundBytes: 0 };
  for (const c of up(after)) {
    const old = new Map(before.connections.find((b) => b.key === c.key)?.rows.map((r) => [r.id, r]));
    for (const row of c.rows) {
      const seen = old.get(row.id);
      // A reloaded page names its first connection and track as before, but counts from zero.
      const from = seen && seen.seconds <= row.seconds && seen.energy <= row.energy && seen.bytes <= row.bytes ? seen : { energy: 0, seconds: 0, bytes: 0 };
      const side = row.type === 'inbound-rtp' ? 'inbound' : 'outbound';
      if (row.type !== 'media-source') levels[`${side}Bytes`] += row.bytes - from.bytes;
      const seconds = row.seconds - from.seconds;
      // A sender without a track keeps its outbound-rtp row, which holds no energy: the far end hears nothing.
      const now = seconds > 0 ? Math.sqrt(Math.max(0, row.energy - from.energy) / seconds) : 0;
      levels[side] = Math.max(levels[side] ?? 0, now);
    }
  }
  return levels;
}

export const SILENT_BELOW = 0.001;

// The runner hides each value of the step's "with:" in an error, so these words differ from the values "sound" and "silent".
export const describe = (v: number | null, silentBelow = SILENT_BELOW): string => (v === null ? 'no audio track' : `${v < silentBelow ? 'nothing audible' : 'audible'} (level ${v.toFixed(5)})`);

snippet('suntory.soundProbe', 'Get a window ready to measure call sound; run this step before the step that opens Suntory in that window. with: as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const pages = probed.get(ctx.session) ?? new Map<string, Page>();
  if (pages.get(pageName(args)) !== page) await page.addInitScript(TAP);
  probed.set(ctx.session, pages.set(pageName(args), page));
});

snippet(
  'suntory.soundLevel',
  'Measure the sound energy of the call in a window, which suntory.soundProbe made ready; the measuring starts after one second. with: seconds (5), inbound and outbound (sound or silent; the step fails on the other), silentBelow (0.001), as. saves: inbound, outbound (levels from 0 to 1, or null without an audio track), inboundBytes, outboundBytes. unproven',
  async (ctx, args) => {
    const page = await pageOf(ctx, args);
    const seconds = ms(args, 5, 'seconds');
    const silentBelow = ms(args, SILENT_BELOW, 'silentBelow');
    if (seconds < 1 || seconds > 120) throw new Error('"seconds" must be from 1 to 120');
    for (const side of ['inbound', 'outbound'] as const) if (args[side] !== undefined && args[side] !== 'sound' && args[side] !== 'silent') throw new Error(`"${side}" must be sound or silent`);
    const ready = await readSound(page);
    if (!ready.tapped) throw new Error('this window cannot be measured: run the probe step before the step that opens Suntory');
    if (!holdsCall(ready)) throw new Error('the window holds no connected call, so there is nothing to measure');
    // A mute or a hold reaches the counters some hundred milliseconds late.
    await sleep(1_000);
    const first = await readSound(page);
    await sleep(seconds * 1000);
    const levels = levelsBetween(first, await readSound(page));
    if (!levels) throw new Error('the call ended while alice measured it');
    const evidenceText = `over ${seconds} s\ninbound (what this window hears): ${describe(levels.inbound, silentBelow)}, ${levels.inboundBytes} bytes\noutbound (what this window sends): ${describe(levels.outbound, silentBelow)}, ${levels.outboundBytes} bytes\n`;
    const failed = (['inbound', 'outbound'] as const).filter((side) => {
      const v = levels[side];
      return args[side] === 'sound' ? v === null || v < silentBelow : args[side] === 'silent' ? v === null || v >= silentBelow : false;
    });
    if (failed.length > 0) throw Object.assign(new Error(failed.map((side) => `${side === 'inbound' ? 'what this window hears' : 'what this window sends'} reads ${describe(levels[side], silentBelow)}, and the step expects ${args[side] === 'sound' ? 'audible' : 'nothing audible'}`).join('\n')), { evidenceText });
    return { value: levels, evidenceText };
  },
);
