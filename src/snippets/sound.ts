import type { Page } from 'playwright';
import type { Session } from '../session.js';
import { pageName, snippet } from './registry.js';
import { ms, pageOf, sleep } from './page.js';

// WebRtcAudioProbe.cs TapScript: the softphone builds its connection while the page loads, so a tap put in later misses it.
const TAP = `(() => {
  if (window.__cphPcTap || !window.RTCPeerConnection) return;
  const Orig = window.RTCPeerConnection;
  window.__cphPcs = [];
  const Patched = function (...args) { const pc = new Orig(...args); window.__cphPcs.push(pc); return pc; };
  Patched.prototype = Orig.prototype;
  Object.getOwnPropertyNames(Orig).forEach((k) => { try { Patched[k] = Orig[k]; } catch (e) { /* read-only */ } });
  window.RTCPeerConnection = Patched;
  window.__cphPcTap = true;
})();`;

// WebRtcAudioProbe.cs ReadScript, plus the energy of the sent sound, which only the media-source row holds.
const READ = `async () => {
  if (!window.__cphPcTap) return { tapped: false };
  const pcs = window.__cphPcs;
  let index = -1;
  pcs.forEach((p, i) => { if (p.connectionState !== 'closed') index = i; });
  if (index < 0) return { tapped: true, index };
  const empty = { energy: 0, seconds: 0, bytes: 0, rows: 0 };
  const inbound = { ...empty }, outbound = { ...empty };
  (await pcs[index].getStats()).forEach((r) => {
    if (r.kind !== 'audio') return;
    const into = r.type === 'inbound-rtp' ? inbound : r.type === 'media-source' ? outbound : null;
    if (into) { into.energy += r.totalAudioEnergy || 0; into.seconds = Math.max(into.seconds, r.totalSamplesDuration || 0); into.rows++; }
    if (r.type === 'inbound-rtp') inbound.bytes += r.bytesReceived || 0;
    if (r.type === 'outbound-rtp') outbound.bytes += r.bytesSent || 0;
  });
  return { tapped: true, index, state: pcs[index].connectionState, inbound, outbound };
}`;

interface Side {
  energy: number;
  seconds: number;
  bytes: number;
  rows: number;
}

export interface SoundReading {
  tapped: boolean;
  index?: number;
  state?: string;
  inbound?: Side;
  outbound?: Side;
}

export interface SoundLevels {
  inbound: number | null;
  outbound: number | null;
  inboundBytes: number;
  outboundBytes: number;
  connection: string;
}

// The session keeps its windows private, so the probe remembers each window that it was put into.
const probed = new WeakMap<Session, Map<string, Page>>();

export const probedPages = (session: Session): Map<string, Page> => probed.get(session) ?? new Map();

export const readSound = (page: Page): Promise<SoundReading> => page.evaluate(`(${READ})()`) as Promise<SoundReading>;

// A level is the root mean square over the time between two readings: 0 is silence, 1 is the loudest sound.
function level(before: Side | undefined, after: Side | undefined): number | null {
  if (!after || after.rows === 0) return null;
  const from = before && before.energy <= after.energy && before.seconds < after.seconds ? before : undefined;
  const seconds = after.seconds - (from?.seconds ?? 0);
  // No sound sample arrived between the readings, which is silence to the listener.
  if (before && before.rows > 0 && after.seconds === before.seconds) return 0;
  if (seconds <= 0) return 0;
  return Math.sqrt(Math.max(0, after.energy - (from?.energy ?? 0)) / seconds);
}

export function levelsBetween(before: SoundReading, after: SoundReading): SoundLevels | undefined {
  if (!after.inbound || !after.outbound) return undefined;
  // A hold or a transfer can open a new connection, whose counters start again from zero.
  const same = before.index === after.index ? before : undefined;
  return {
    inbound: level(same?.inbound, after.inbound),
    outbound: level(same?.outbound, after.outbound),
    inboundBytes: after.inbound.bytes - (same?.inbound?.bytes ?? 0),
    outboundBytes: after.outbound.bytes - (same?.outbound?.bytes ?? 0),
    connection: after.state ?? '',
  };
}

export const SILENT_BELOW = 0.001;

export const describe = (v: number | null, silentBelow = SILENT_BELOW): string => (v === null ? 'no audio track' : `${v < silentBelow ? 'silent' : 'sound'} (level ${v.toFixed(5)})`);

snippet('suntory.soundProbe', 'Get a window ready to measure call sound; run this step before the step that opens Suntory in that window. with: as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const pages = probed.get(ctx.session) ?? new Map<string, Page>();
  if (pages.get(pageName(args)) !== page) await page.addInitScript(TAP);
  probed.set(ctx.session, pages.set(pageName(args), page));
});

snippet(
  'suntory.soundLevel',
  'Measure the sound energy of the call in a window, which suntory.soundProbe made ready. with: seconds (5), inbound and outbound (sound or silent; the step fails on the other), silentBelow (0.001), as. saves: inbound, outbound (levels from 0 to 1), inboundBytes, outboundBytes, connection. unproven',
  async (ctx, args) => {
    const page = await pageOf(ctx, args);
    const seconds = ms(args, 5, 'seconds');
    const silentBelow = ms(args, SILENT_BELOW, 'silentBelow');
    if (seconds < 1 || seconds > 120) throw new Error('"seconds" must be from 1 to 120');
    for (const side of ['inbound', 'outbound'] as const) if (args[side] !== undefined && args[side] !== 'sound' && args[side] !== 'silent') throw new Error(`"${side}" must be sound or silent`);
    const first = await readSound(page);
    if (!first.tapped) throw new Error('this window cannot measure sound: run suntory.soundProbe before the step that opens Suntory');
    if (first.index === undefined || first.index < 0) throw new Error('the window holds no call, so there is no sound to measure');
    await sleep(seconds * 1000);
    const levels = levelsBetween(first, await readSound(page));
    if (!levels) throw new Error('the call ended while alice measured its sound');
    const evidenceText = `over ${seconds} s, connection ${levels.connection}\ninbound (what this window hears): ${describe(levels.inbound, silentBelow)}, ${levels.inboundBytes} bytes\noutbound (what this window sends): ${describe(levels.outbound, silentBelow)}, ${levels.outboundBytes} bytes\n`;
    const failed = (['inbound', 'outbound'] as const).filter((side) => {
      const v = levels[side];
      return args[side] === 'sound' ? v === null || v < silentBelow : args[side] === 'silent' ? v !== null && v >= silentBelow : false;
    });
    if (failed.length > 0) throw Object.assign(new Error(failed.map((side) => `the ${side} sound reads ${describe(levels[side], silentBelow)}; the step expects ${args[side]}`).join('\n')), { evidenceText });
    return { value: levels, evidenceText };
  },
);
