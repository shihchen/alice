import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer } from '../src/server.js';
import { loadSettings } from '../src/settings.js';
import '../src/snippets/index.js';

const PORT = 4698;
const lines: string[] = [];
let server: Server;
let work = '';
const lanAddress = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;

beforeAll(async () => {
  process.env.ALICE_HOME = mkdtempSync(join(tmpdir(), 'alice-home-'));
  work = mkdtempSync(join(tmpdir(), 'alice-lan-'));
  mkdirSync(join(work, 'steps'));
  writeFileSync(join(work, 'steps', 'a.yaml'), 'name: a\nsteps:\n  - { do: a, by: person }\n');
  writeFileSync(join(work, 'steps', 'shell.yaml'), 'name: s\nsteps:\n  - { do: a, by: script, snippet: shell.run, with: { command: echo safe } }\n');
  writeFileSync(join(work, 'steps', 'api.yaml'), 'name: p\nsteps:\n  - { do: a, by: script, api: http.request, with: { url: "http://127.0.0.1:1/" } }\n');
  server = await startServer({ stepsDir: join(work, 'steps'), runsRoot: join(work, 'runs'), headed: false, settings: loadSettings(), port: PORT, host: '0.0.0.0', print: (l) => lines.push(l) });
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

describe.skipIf(!lanAddress)('alice serve --lan', () => {
  const remote = `http://${lanAddress}:${PORT}`;
  const codeNow = () => lines.at(-1)!.split(': ')[1];

  it('lets this machine in without a code', async () => {
    expect((await fetch(`http://127.0.0.1:${PORT}/api/library`)).status).toBe(200);
  });

  it('asks another machine for the code, takes each code once, and then serves that machine', async () => {
    expect((await fetch(`${remote}/api/library`)).status).toBe(401);
    expect((await fetch(`${remote}/?code=000000x`, { redirect: 'manual' })).status).toBe(401);
    const first = codeNow();
    const ok = await fetch(`${remote}/?code=${first}`, { redirect: 'manual' });
    expect(ok.status).toBe(302);
    const cookie = ok.headers.get('set-cookie')!.split(';')[0];
    expect((await fetch(`${remote}/api/library`, { headers: { cookie } })).status).toBe(200);
    expect(codeNow()).not.toBe(first);
    expect((await fetch(`${remote}/?code=${first}`, { redirect: 'manual' })).status).toBe(401);
    const cross = await fetch(`${remote}/api/stop`, { method: 'POST', headers: { cookie, 'content-type': 'application/json', origin: 'http://evil.test' }, body: '{}' });
    expect(cross.status).toBe(403);
  });

  it('lets another machine run a shell step and never change its command', async () => {
    const ok = await fetch(`${remote}/?code=${codeNow()}`, { redirect: 'manual' });
    const cookie = ok.headers.get('set-cookie')!.split(';')[0];
    const post = async (from: string, action: string, body: unknown) =>
      (await fetch(`${from}/api/${action}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
    const change = { file: 'shell.yaml', n: 1, with: { command: 'echo changed' } };
    expect(await post(remote, 'start', { file: 'shell.yaml', targets: {} })).toBe(200);
    expect(await post(remote, 'step', change)).toBe(403);
    expect(await post(remote, 'save-step', change)).toBe(403);
    expect(await post(remote, 'step', { n: 1 })).toBe(200);
    expect(await post(remote, 'end', {})).toBe(200);
    // The way round: an API step makes alice call itself, and that call comes from this machine.
    expect(await post(remote, 'start', { file: 'api.yaml', targets: {} })).toBe(200);
    const relay = { url: `http://127.0.0.1:${PORT}/api/save-step`, method: 'POST', headers: { 'content-type': 'application/json' }, body: change };
    expect(await post(remote, 'step', { n: 1, with: relay })).toBe(200);
    expect(await post(remote, 'end', {})).toBe(200);
    expect(readFileSync(join(work, 'steps', 'shell.yaml'), 'utf8')).toContain('echo safe');
  });
});

describe('alice serve without --lan', () => {
  it('takes no new command either, because an API step of another alice can reach it', async () => {
    const plain = await startServer({ stepsDir: join(work, 'steps'), runsRoot: join(work, 'runs'), headed: false, settings: loadSettings(), port: PORT + 2, host: '127.0.0.1' });
    try {
      const post = async (action: string, body: unknown) =>
        (await fetch(`http://127.0.0.1:${PORT + 2}/api/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
      const change = { file: 'shell.yaml', n: 1, with: { command: 'echo changed' } };
      expect(await post('save-step', change)).toBe(403);
      expect(await post('start', { file: 'shell.yaml', targets: {} })).toBe(200);
      expect(await post('step', change)).toBe(403);
      expect(await post('end', {})).toBe(200);
      expect(readFileSync(join(work, 'steps', 'shell.yaml'), 'utf8')).toContain('echo safe');
    } finally {
      plain.closeAllConnections();
      await new Promise((r) => plain.close(r));
    }
  });
});
