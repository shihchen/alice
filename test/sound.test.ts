import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { LiveRun } from '../src/runner.js';
import { parseStepFile } from '../src/stepfile.js';
import { levelsBetween, type SoundReading } from '../src/snippets/sound.js';
import '../src/tools/index.js';
import { newSession, runner, Stub } from './stub.js';

// Two connections in one page call each other; each side sends a tone at the loudness the address names.
const PAGE = `
  <button id="go">start</button><p id="state"></p>
  <script>
    const [near, far] = location.pathname.slice(1).split('-').map(Number);
    go.onclick = async () => {
      const ctx = new AudioContext();
      await ctx.resume();
      const voice = (gain) => { const o = ctx.createOscillator(), g = ctx.createGain(), d = ctx.createMediaStreamDestination(); g.gain.value = gain; o.connect(g).connect(d); o.start(); return d.stream.getAudioTracks()[0]; };
      const a = new RTCPeerConnection(), b = new RTCPeerConnection();
      window.ends = [a, b];
      // The far end stands for another computer, so the probe must not measure it.
      if (window.__cphPcs) __cphPcs.splice(__cphPcs.indexOf(a), 1);
      a.onicecandidate = (e) => e.candidate && b.addIceCandidate(e.candidate);
      b.onicecandidate = (e) => e.candidate && a.addIceCandidate(e.candidate);
      for (const pc of [a, b]) pc.ontrack = (e) => { const s = new Audio(); s.srcObject = new MediaStream([e.track]); s.play(); (window.players ||= []).push(s); };
      a.addTrack(voice(far)); b.addTrack(voice(near));
      await a.setLocalDescription(); await b.setRemoteDescription(a.localDescription);
      await b.setLocalDescription(); await a.setRemoteDescription(b.localDescription);
      b.onconnectionstatechange = () => { state.textContent = b.connectionState; };
      if (b.connectionState === 'connected') state.textContent = 'connected';
    };
  </script>`;

vi.setConfig({ testTimeout: 20_000 });

let stub: Stub;
const session = newSession();
const run = runner(session);

// The path names the loudness of this window's own voice, then of the voice it hears.
async function call(path: string, as = 'main') {
  const page = await session.page(as);
  await page.goto(`${stub.url}/${path}`);
  await page.click('#go');
  await page.locator('#state', { hasText: 'connected' }).waitFor({ timeout: 15_000 });
  return page;
}

beforeAll(async () => {
  stub = await Stub.start(() => ({ html: PAGE }));
});
afterAll(async () => {
  await session.close();
  await stub.stop();
});

describe('sound measurement', () => {
  it('asks for the probe, then for a call', async () => {
    await run('web.open', { url: `${stub.url}/0-0` });
    await expect(run('suntory.soundLevel', { seconds: 1 })).rejects.toThrow('run the probe step before');
    await run('suntory.soundProbe');
    await run('web.open', { url: `${stub.url}/0-0` });
    await expect(run('suntory.soundLevel', { seconds: 1 })).rejects.toThrow('holds no connected call');
    await (await session.page()).evaluate('new RTCPeerConnection()');
    await expect(run('suntory.soundLevel', { seconds: 1, inbound: 'silent', outbound: 'silent' })).rejects.toThrow('holds no connected call');
  });

  it('hears a tone both ways', async () => {
    await call('0.5-0.5');
    const out = await run('suntory.soundLevel', { seconds: 2, inbound: 'sound', outbound: 'sound' });
    // Chromium takes the energy from each slice's peak, so a tone of height 0.5 reads about 0.5.
    for (const side of ['inbound', 'outbound']) {
      expect(out.value[side]).toBeGreaterThan(0.4);
      expect(out.value[side]).toBeLessThan(0.6);
    }
    await expect(run('suntory.soundLevel', { seconds: 1, inbound: 'silent' })).rejects.toThrow('what this window hears reads audible');
  }, 30_000);

  it('reads a silent call as silent although bytes arrive', async () => {
    await call('0-0');
    const out = await run('suntory.soundLevel', { seconds: 2, inbound: 'silent', outbound: 'silent' });
    expect(out.value.inboundBytes).toBeGreaterThan(0);
    const e = await run('suntory.soundLevel', { seconds: 1, inbound: 'sound' }).catch((x) => x);
    expect(e.message).toContain('what this window hears reads nothing audible');
    expect(e.evidenceText).toContain('inbound (what this window hears): nothing audible');
  }, 30_000);

  it('tells the two directions apart', async () => {
    await call('0.5-0');
    await run('suntory.soundLevel', { seconds: 2, inbound: 'silent', outbound: 'sound' });
    await call('0-0.5');
    await run('suntory.soundLevel', { seconds: 2, inbound: 'sound', outbound: 'silent' });
  }, 40_000);

  it('reads a muted call as silent after a loud start, beside an idle second connection', async () => {
    const page = await call('0.5-0.5');
    await run('suntory.soundProbe');
    await page.evaluate('new RTCPeerConnection(); ends.forEach((p) => p.getSenders().forEach((s) => { s.track.enabled = false; }))');
    await run('suntory.soundLevel', { seconds: 2, inbound: 'silent', outbound: 'silent' });
  }, 30_000);

  it('keeps a subclass of the connection whole', async () => {
    await run('web.open', { url: `${stub.url}/0-0` });
    const page = await session.page();
    expect(await page.evaluate('(() => { class S extends RTCPeerConnection { hi() { return 1; } } const s = new S(); return [s.hi(), s instanceof S, __cphPcs.length]; })()')).toEqual([1, true, 1]);
  });

  it('compares each track with itself', () => {
    const row = (id: string, energy: number, seconds: number) => ({ id, type: 'inbound-rtp', energy, seconds, bytes: 0 });
    const reading = (...rows: ReturnType<typeof row>[]): SoundReading => ({ tapped: true, connections: [{ key: '0/0', state: 'connected', rows }] });
    expect(levelsBetween(reading(row('a', 5, 10), row('b', 9, 10)), reading(row('a', 5, 15)))!.inbound).toBe(0);
    expect(levelsBetween(reading(row('a', 5, 10)), reading(row('a', 5, 15), row('b', 1, 4)))!.inbound).toBe(0.5);
    expect(levelsBetween(reading(), reading())!.inbound).toBeNull();
    expect(levelsBetween(reading(row('a', 50, 200)), reading(row('a', 2.5, 10)))!.inbound).toBe(0.5);
  });

  it('reports a call that ended during the measurement', async () => {
    const page = await call('0.5-0.5');
    await page.evaluate('setTimeout(() => ends.forEach((p) => p.close()), 1_500)');
    await expect(run('suntory.soundLevel', { seconds: 1 })).rejects.toThrow('the call ended');
  }, 30_000);

  it('puts the levels on the step card through the sound tool', async () => {
    const steps = `name: t\ntools: [sound]\nsteps:\n  - {do: ready, by: script, snippet: suntory.soundProbe, with: {as: tool}}\n  - {do: open, by: script, snippet: web.open, with: {as: tool, url: "${stub.url}/0-0.5"}}\n  - {do: start, by: script, snippet: web.click, with: {as: tool, selector: "#go"}}\n  - {do: wait, by: script, snippet: web.expectText, with: {as: tool, text: connected}}\n  - {do: listen, by: script, snippet: suntory.soundLevel, with: {as: tool, seconds: 2}}`;
    const live = new LiveRun(parseStepFile(steps, 'steps/sound.yaml'), {
      mode: 'full', pauseMs: 0, from: 1, runsRoot: mkdtempSync(join(tmpdir(), 'alice-')), headed: false, session, print: () => undefined,
      ask: { enter: async () => undefined, text: async () => '', choice: async () => 'yes' },
    } as any);
    for (let n = 1; n <= 5; n++) await live.runStep(n);
    const last = live.toolEntries.filter((t) => t.tool === 'sound').at(-1)!;
    expect(last.summary).toMatch(/tool: hears audible \(level 0\.\d+\), sends nothing audible/);
    expect(live.toolEntries.find((t) => t.n === 2)!.summary).toContain('tool: no connected call');
    expect(existsSync(join(live.dir, last.files![0]))).toBe(true);
    expect(JSON.parse(readFileSync(join(live.dir, last.files![0]), 'utf8')).tool.inbound).toBeGreaterThan(0.05);
    expect(readdirSync(live.dir).some((f) => f.endsWith('sound.json'))).toBe(true);
  }, 40_000);
});
