import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer } from '../src/server.js';
import { loadSettings } from '../src/settings.js';
import '../src/snippets/index.js';
import '../src/tools/index.js';

const TOKEN = 'eyJhbGciOiJSUzI1NiJ9.c2VjcmV0c2VjcmV0c2VjcmV0.c2lnbmF0dXJl';
const home = mkdtempSync(join(tmpdir(), 'alice-home-'));
const work = mkdtempSync(join(tmpdir(), 'alice-serve-'));
const stepsDir = join(work, 'steps');
const runsRoot = join(work, 'runs');
const PORT = 4699;
const base = `http://127.0.0.1:${PORT}`;
let stub: Server;
let alice: Server;
let stubUrl = '';

const STEPS = `name: Served test
steps:
  - do: Open the stub page
    by: script
    snippet: web.open
    with: { url: "{{target.stubUrl}}/page" }
  - do: Check that the page shows the seat
    by: script
    snippet: web.expectText
    with: { text: seat 1001 }
  - do: Look at the page
    by: person
    why: a test needs a person step
    expect: Does the page show the seat?
  - do: Name the seat
    by: person
    why: a test needs a typed answer
    ask: Which seat
    save: seat
  - do: Check a text that the page never shows
    by: script
    snippet: web.expectText
    with: { text: "{{seat}} never shows" }
`;

async function post(action: string, body: unknown = {}, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/api/${action}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
}
const state = async () => (await (await fetch(`${base}/api/state?file=served.yaml`)).json()) as any;
async function until(done: (s: any) => boolean, what: string): Promise<any> {
  for (let i = 0; i < 300; i++) {
    const s = await state();
    if (done(s)) return s;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`never happened: ${what}`);
}
const lastOf = (s: any, n: number) => s.entries.filter((e: any) => e.kind === 'step' && e.n === n).at(-1);

beforeAll(async () => {
  process.env.ALICE_HOME = home;
  mkdirSync(stepsDir, { recursive: true });
  writeFileSync(join(stepsDir, 'served.yaml'), STEPS);
  stub = createServer((req, res) => {
    if (req.url === '/page') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<p id="out">loading</p><script>fetch('/api/seat?access_token=${TOKEN}', { method: 'POST', headers: { authorization: 'Bearer ${TOKEN}', 'content-type': 'application/json' }, body: JSON.stringify({ password: 'hunter2hunter2', seat: 1001 }) }).then((r) => r.json()).then((j) => (document.getElementById('out').textContent = 'seat ' + j.extension));</script>`);
    } else {
      res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'sid=cookie-secret-value' });
      res.end(JSON.stringify({ extension: '1001', access_token: TOKEN, nested: { refreshToken: 'refresh-secret-value' } }));
    }
  });
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', () => r()));
  stubUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
  alice = await startServer({ stepsDir, runsRoot, headed: false, settings: loadSettings(), port: PORT, host: '127.0.0.1' });
});

afterAll(async () => {
  alice.closeAllConnections();
  await new Promise((r) => alice.close(r));
  await new Promise((r) => stub.close(r));
});

describe('the alice server', () => {
  it('refuses a caller that names another host, and a request from another site', async () => {
    const status = await new Promise<number>((done) => {
      request({ host: '127.0.0.1', port: PORT, path: '/api/library', headers: { host: 'evil.test' } }, (res) => done(res.statusCode ?? 0)).end();
    });
    expect(status).toBe(403);
    expect((await post('stop', {}, { origin: 'http://evil.test' })).status).toBe(403);
  });

  it('lists the step file in the library', async () => {
    const lib = (await (await fetch(`${base}/api/library`)).json()) as any;
    expect(lib.files).toMatchObject([{ rel: 'served.yaml', name: 'Served test', steps: 5, person: 2, last: 'never run' }]);
  });

  it('refuses to start while a needed target is empty, on a refused tenant, and on a live tenant without a yes', async () => {
    expect((await post('start', { file: 'served.yaml', targets: {} })).body.error).toContain('needs the target "stubUrl"');
    expect((await post('start', { file: 'served.yaml', targets: { tenant: 'hendersondental', extra: { stubUrl } } })).body.error).toContain('never runs against hendersondental');
    const live = await post('start', { file: 'served.yaml', targets: { tenant: 'waynedental', extra: { stubUrl } } });
    expect(live).toMatchObject({ status: 409, body: { needsLiveConfirm: true } });
    expect((await state()).live).toBe(false);
  });

  it('runs steps from clicks, takes answers, keeps notes and screenshots, and hides secrets in the capture', async () => {
    expect((await post('start', { file: 'served.yaml', targets: { extra: { stubUrl } } })).status).toBe(200);
    expect((await post('switch', { tool: 'network', on: true })).status).toBe(200);

    const [first, second] = await Promise.all([post('step', { n: 1, action: 'run' }), post('step', { n: 1, action: 'run' })]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    await until((s) => lastOf(s, 1)?.outcome === 'pass' && s.running === undefined, 'step 1 passes');
    expect((await state()).entries.filter((e: any) => e.kind === 'step' && e.n === 1)).toHaveLength(1);
    await post('step', { n: 2, action: 'run' });
    let s = await until((x) => lastOf(x, 2)?.outcome === 'pass', 'step 2 passes');
    expect(lastOf(s, 1).evidence).toEqual(['step-001.png']);

    const dir = join(runsRoot, s.dir);
    const captures = readdirSync(dir).filter((f) => f.endsWith('.network.json'));
    expect(captures.length).toBeGreaterThan(0);
    const text = captures.map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
    expect(text).toContain('/api/seat');
    expect(text).toContain('"extension\\":\\"1001\\"');
    for (const secret of ['c2VjcmV0', 'hunter2', 'cookie-secret-value', 'refresh-secret-value']) expect(text).not.toContain(secret);
    expect(readFileSync(join(dir, 'run.jsonl'), 'utf8')).not.toContain('c2VjcmV0');

    const calls = JSON.parse(readFileSync(join(dir, captures[0]), 'utf8')) as any[];
    const index = calls.findIndex((c) => c.url.includes('/api/seat'));
    const made = await post('make-step', { file: 'served.yaml', n: 2, capture: captures[0], index, api: true, checks: ['no-token', 'headers'] });
    expect(made.body).toMatchObject({ added: 3, after: 2, hidden: true });
    expect((await post('save-step', { file: 'served.yaml', n: 5, with: { text: 'moved with its step' } })).body).toEqual({ saved: true });
    const { loadStepFile } = await import('../src/stepfile.js');
    const onDisk = loadStepFile(join(stepsDir, 'served.yaml')).steps;
    expect(onDisk).toHaveLength(8);
    expect(onDisk[7]).toMatchObject({ do: 'Check a text that the page never shows', with: { text: 'moved with its step' } });
    expect(onDisk[6].do).toBe('Name the seat');
    const text2 = readFileSync(join(stepsDir, 'served.yaml'), 'utf8');
    expect(text2).toContain('url: "{{target.stubUrl}}/api/seat?access_token=%5Bhidden%5D"');
    expect(text2).toContain('security: no-token');
    expect(text2).toContain('auth: window main');
    expect((await state()).file.steps).toHaveLength(5);
    writeFileSync(join(stepsDir, 'served.yaml'), STEPS);

    await post('step', { n: 3, action: 'run', answer: 'yes' });
    await until((x) => lastOf(x, 3)?.outcome === 'pass', 'step 3 takes the yes');

    await post('run-to', { n: 5 });
    s = await until((x) => x.pending?.kind === 'text', 'step 4 waits for a typed answer');
    expect(s.pending.n).toBe(4);
    expect((await post('tool', { tool: 'note', n: 4, input: { text: 'the seat list looked slow' } })).status).toBe(200);
    expect((await post('tool', { tool: 'screenshot', n: 4, input: { text: 'while waiting' } })).body.files[0]).toMatch(/^step-004\.shot-\d{6}\.png$/);
    expect((await post('tool', { tool: 'note', n: 4, input: { text: ' ' } })).status).toBe(400);
    expect((await post('answer', { n: 3, text: 'late second click' })).status).toBe(409);
    await post('answer', { n: 4, text: 'Front Desk' });
    s = await until((x) => lastOf(x, 5)?.outcome === 'fail' && x.auto === undefined, 'step 5 fails and the row of steps stops');
    expect(lastOf(s, 5).error).toContain('Front Desk never shows');
    expect(s.entries.filter((e: any) => e.kind === 'tool' && e.n === 4).map((e: any) => e.tool)).toEqual(expect.arrayContaining(['note', 'screenshot']));

    await post('step', { n: 5, action: 'run', with: { text: 'seat 1001' } });
    s = await until((x) => lastOf(x, 5)?.outcome === 'pass', 'step 5 passes with a changed value');
    expect(lastOf(s, 5)).toMatchObject({ attempt: 2, changed: { with: ['text'] } });

    const end = await post('end');
    expect(end.body).toMatchObject({ passed: true, counts: { pass: 5, fail: 0 } });
    expect((await post('step', { n: 1, action: 'run' })).status).toBe(409);
    expect((await state()).live).toBe(false);
  }, 60_000);

  it('saves a changed value to the step file and keeps the file loadable', async () => {
    expect((await post('save-step', { file: 'served.yaml', n: 2, with: { text: 'seat 1001', as: 'main' } })).body).toEqual({ saved: true });
    expect(readFileSync(join(stepsDir, 'served.yaml'), 'utf8')).toContain('as: main');
    expect((await post('save-step', { file: '../outside.yaml', n: 1, with: {} })).status).toBe(404);
  });
});

describe('the tester\'s own files', () => {
  it('adds a snippet, a security check and a step tool from one file each, and skips a broken file', async () => {
    const { loadExtensions } = await import('../src/extend.js');
    const { findSnippet } = await import('../src/snippets/registry.js');
    const { findTool } = await import('../src/tools/registry.js');
    const dir = mkdtempSync(join(tmpdir(), 'alice-own-'));
    writeFileSync(join(dir, 'a.mjs'), "export default (alice) => { alice.snippet('mine.hello', 'say hello', async () => ({ value: 'hello' })); alice.securityCheck('mine.check', 'my check', async () => ({ value: 1 })); alice.tool({ name: 'stamp', label: 'Stamp', about: 'stamp the step', kind: 'button', run: async () => ({ text: 'stamped' }) }); };");
    writeFileSync(join(dir, 'b.mjs'), 'export const nothing = 1;');
    const loaded = await loadExtensions([dir]);
    expect(loaded).toEqual([join(dir, 'a.mjs')]);
    expect(findSnippet('mine.hello')).toBeDefined();
    expect(findSnippet('security.mine.check')).toBeDefined();
    expect(findTool('stamp')?.label).toBe('Stamp');
    expect(((await (await fetch(`${base}/api/state?file=served.yaml`)).json()) as any).tools.map((t: any) => t.name)).toContain('stamp');
  });
});
