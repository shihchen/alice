import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { briefing } from '../src/briefing.js';
import { readRun } from '../src/runlog.js';
import { LiveRun } from '../src/runner.js';
import '../src/snippets/index.js';
import { proof } from '../src/snippets/dpop.js';
import { parseStepFile } from '../src/stepfile.js';
import { keys, sessions } from '../src/vault.js';

const SECRET = 'root-secret-9f2c';
const TOKEN = `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from('{"client_id":"root"}').toString('base64url')}.c2lnbmF0dXJlLW9mLXRoZS10b2tlbg`;
let stub: Server;
let base = '';
let lax = false;
const made: string[] = [];

beforeAll(async () => {
  stub = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.url === '/connect/token') {
        const form = new URLSearchParams(raw);
        if (form.get('grant_type') !== 'client_credentials' || form.get('client_secret') !== SECRET) return json(400, { error: 'invalid_client', error_description: `no client has the secret ${form.get('client_secret')}` });
        return json(200, { access_token: TOKEN, token_type: 'Bearer', expires_in: 3600, scope: form.get('scope') });
      }
      // A real server reads one Authorization value; two joined values are malformed and still refused here.
      if (!lax && req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { error: 'sign in' });
      if (req.method === 'PUT') {
        made.push(req.url ?? '');
        return json(200, { ...JSON.parse(raw), requireClientSecret: false });
      }
      return json(200, { clientId: 'x', requireClientSecret: false });
    });
  });
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
  process.env.ALICE_TEST_CLIENT_SECRET = SECRET;
});

afterAll(async () => {
  await new Promise((r) => stub.close(r));
});

const STEPS = (secret = '{{env.ALICE_TEST_CLIENT_SECRET}}') => `name: The client API takes the admin token alone
covers: [PLAT-1]
steps:
  - { do: Make a name, by: script, snippet: make.name, with: { prefix: t630 }, save: id }
  - { do: Get the admin token, by: script, snippet: oauth.clientToken, with: { ssoUrl: "${base}", clientId: root, scope: "cfg:write", secret: "${secret}" }, save: admin }
  - { do: Create the client, by: script, api: http.request, with: { url: "${base}/api/client/{{id}}-a", method: put, auth: client admin, headers: { Authorization: Bearer own }, body: { clientId: "{{id}}-a", enabled: false } }, expect: { status: 200, json: { requireClientSecret: false } }, save: made }
  - { do: Read the client, by: script, api: http.request, with: { url: "${base}/api/client/x", auth: client admin }, expect: { status: 200, json: { requireClientSecret: "{{made.body.enabled}}" } } }
  - { do: No token, by: script, security: no-token, with: { url: "${base}/api/client/x", auth: client admin } }
  - { do: A changed token, by: script, security: bad-token, with: { url: "${base}/api/client/x", auth: client admin } }
`;

async function runAll(text: string) {
  const file = parseStepFile(text, 'steps/oauth.yaml');
  const live = new LiveRun(file, {
    runsRoot: mkdtempSync(join(tmpdir(), 'alice-oauth-')), headed: false, print: () => undefined,
    ask: { enter: async () => undefined, text: async () => '', choice: async () => 'yes' },
    vars: { target: { tenant: 'mytenant', live: false } },
  });
  const outcomes: string[] = [];
  for (let n = 1; n <= file.steps.length; n++) {
    const entry = await live.runStep(n);
    outcomes.push(entry.outcome === 'pass' ? 'pass' : `fail: ${(entry.error ?? '').split('\n')[0]}`);
  }
  await live.end();
  const log = readdirSync(live.dir).map((f) => readFileSync(join(live.dir, f), 'utf8')).join('\n');
  return { outcomes, log, file, dir: live.dir };
}

describe('a client token', () => {
  it('reaches an API step, and the two refusals pass, with no secret in the run folder', async () => {
    lax = false;
    const { outcomes, log, file, dir } = await runAll(STEPS());
    expect(outcomes).toEqual(['pass', 'pass', 'pass', 'pass', 'pass', 'pass']);
    expect(made[0]).toMatch(/^\/api\/client\/t630-[0-9a-f]{8}-a$/);
    expect(log).not.toContain(SECRET);
    expect(log).not.toContain(TOKEN);
    expect(log).not.toContain(TOKEN.split('.')[2]);

    const text = briefing(file, readRun(dir));
    expect(text).toContain('Test briefing for PLAT-1');
    expect(text).toContain('Expected behavior: The client API takes the admin token alone');
    expect(text).toContain('Result: PASS (6 of 6 steps passed)');
    expect(text).toMatch(/3\. PASS: Create the client\n {3}Expected: status 200, requireClientSecret false/);
  }, 30_000);

  it('fails the refusal steps against a server that answers 200 to anyone', async () => {
    lax = true;
    const { outcomes, file, dir } = await runAll(STEPS());
    expect(outcomes.slice(0, 4)).toEqual(['pass', 'pass', 'pass', 'pass']);
    expect(outcomes[4]).toMatch(/^fail: the server did not refuse/);
    expect(outcomes[5]).toMatch(/^fail: the server did not refuse/);
    expect(briefing(file, readRun(dir))).toContain('Result: FAIL at step 5 (4 of 6 steps passed)');
  }, 30_000);

  it('fails with the server\'s error and no secret when the secret is wrong', async () => {
    lax = false;
    const { outcomes, log } = await runAll(STEPS('wrong-secret-77aa'));
    expect(outcomes[1]).toBe('fail: the token request for root answered 400 invalid_client');
    expect(outcomes[2]).toMatch(/no token is kept under "admin"/);
    expect(log).not.toContain('wrong-secret-77aa');
  }, 30_000);

  it('never goes to a live tenant without the step\'s own word', async () => {
    const file = parseStepFile(STEPS(), 'steps/oauth.yaml');
    const live = new LiveRun(file, {
      runsRoot: mkdtempSync(join(tmpdir(), 'alice-oauth-')), headed: false, print: () => undefined,
      ask: { enter: async () => undefined, text: async () => '', choice: async () => 'yes' },
      vars: { target: { tenant: 'mytenant', live: true } },
    });
    const entry = await live.runStep(2);
    await live.end();
    expect(entry.outcome).toBe('fail');
    expect(entry.error).toContain('live tenant');
  }, 30_000);
});

describe('a kept client token', () => {
  it('goes to no server but the one that gave it', async () => {
    lax = false;
    const text = STEPS().replace(`url: "${base}/api/client/x", auth: client admin }, expect: { status: 200`, 'url: "http://127.0.0.1:9/api/client/x", auth: client admin }, expect: { status: 200');
    const { outcomes } = await runAll(text);
    expect(outcomes[3]).toMatch(/alice sends the token to no other server/);
  }, 30_000);
});

describe('dpop.readToken', () => {
  const tokenWith = (claims: Record<string, unknown>) => `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
  const run = async (claims: Record<string, unknown>, bound: string) => {
    const file = parseStepFile(`name: t\nsteps:\n  - { do: Read, by: script, snippet: dpop.readToken, with: { bound: ${bound} }, save: t }\n`, 'steps/read.yaml');
    const live = new LiveRun(file, { runsRoot: mkdtempSync(join(tmpdir(), 'alice-read-')), headed: false, print: () => undefined, ask: { enter: async () => undefined, text: async () => '', choice: async () => 'yes' }, vars: {} });
    proof('mine', { url: 'https://example.test/connect/token' });
    const jwk = keys.get('mine')!.jwk;
    const jkt = createHash('sha256').update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })).digest('base64url');
    sessions.set('mobile', { tokenUrl: 'https://example.test/connect/token', clientId: 'curve_mobile', refreshToken: 'r', accessToken: tokenWith(claims.cnf === 'mine' ? { ...claims, cnf: { jkt } } : claims) });
    const entry = await live.runStep(1);
    await live.end();
    return entry;
  };

  it('passes when the token names the key of the sign-in', async () => {
    const entry = await run({ client_id: 'curve_mobile', iat: 100, exp: 1000, cnf: 'mine' }, 'true');
    expect(entry.outcome).toBe('pass');
    expect(entry.save?.value).toMatchObject({ bound: true, clientId: 'curve_mobile', lifetime: 900 });
  });

  it('fails when the token names no key', async () => {
    const entry = await run({ client_id: 'curve_mobile', iat: 100, exp: 1000 }, 'true');
    expect(entry.outcome).toBe('fail');
    expect(entry.error).toContain('does not name the key');
  });
});
