import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer } from '../src/server.js';
import { loadSettings } from '../src/settings.js';

const PORT = 4698;
const lines: string[] = [];
let server: Server;
const lanAddress = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;

beforeAll(async () => {
  process.env.ALICE_HOME = mkdtempSync(join(tmpdir(), 'alice-home-'));
  const work = mkdtempSync(join(tmpdir(), 'alice-lan-'));
  mkdirSync(join(work, 'steps'));
  writeFileSync(join(work, 'steps', 'a.yaml'), 'name: a\nsteps:\n  - { do: a, by: person }\n');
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
});
