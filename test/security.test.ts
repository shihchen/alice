import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LiveRun } from '../src/runner.js';
import { Session } from '../src/session.js';
import '../src/snippets/index.js';
import { parseStepFile } from '../src/stepfile.js';

// A stub sign-in server. "strict" checks every proof the way RFC 9449 asks; "lax" answers 200 to everything.
let strict = true;
let stub: Server;
let base = '';
const codes = new Map<string, string>();
const refresh = new Map<string, string>();
const usedJti = new Set<string>();
const issued: string[] = [];

function thumbprintOf(dpop: string | undefined, url: string): string | { error: string } {
  if (!dpop) return { error: 'invalid_request' };
  try {
    const [h, b, sig] = dpop.split('.');
    const head = JSON.parse(Buffer.from(h, 'base64url').toString());
    const body = JSON.parse(Buffer.from(b, 'base64url').toString());
    const key = createPublicKey({ key: head.jwk, format: 'jwk' });
    const good = verify('sha256', Buffer.from(`${h}.${b}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'));
    if (!good || head.typ !== 'dpop+jwt' || body.htm !== 'POST' || body.htu !== url) return { error: 'invalid_dpop_proof' };
    if (Math.abs(Date.now() / 1000 - body.iat) > 300 || usedJti.has(body.jti)) return { error: 'invalid_dpop_proof' };
    usedJti.add(body.jti);
    return createHash('sha256').update(JSON.stringify({ crv: head.jwk.crv, kty: head.jwk.kty, x: head.jwk.x, y: head.jwk.y })).digest('base64url');
  } catch {
    return { error: 'invalid_dpop_proof' };
  }
}

beforeAll(async () => {
  process.env.ALICE_HOME = mkdtempSync(join(tmpdir(), 'alice-home-'));
  stub = createServer((req, res) => {
    const url = new URL(req.url ?? '/', base);
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/connect/authorize') {
      const code = randomUUID();
      codes.set(code, url.searchParams.get('code_challenge') ?? '');
      res.writeHead(302, { location: `${url.searchParams.get('redirect_uri')}?code=${code}&state=${url.searchParams.get('state')}` });
      return res.end();
    }
    if (url.pathname === '/connect/token') {
      let text = '';
      req.on('data', (c) => (text += c));
      req.on('end', () => {
        const form = new URLSearchParams(text);
        const grant = () => {
          const token = `refresh-${randomUUID()}`;
          issued.push(token);
          return token;
        };
        if (!strict) {
          const token = grant();
          refresh.set(token, 'any');
          return json(200, { access_token: `access-${randomUUID()}`, refresh_token: token, token_type: 'DPoP', expires_in: 900 });
        }
        const jkt = thumbprintOf(req.headers.dpop as string | undefined, `${base}/connect/token`);
        if (typeof jkt !== 'string') return json(400, { error: jkt.error, error_description: 'the proof is missing or wrong' });
        if (form.get('grant_type') === 'authorization_code') {
          const challenge = codes.get(form.get('code') ?? '');
          if (challenge !== createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url')) return json(400, { error: 'invalid_grant' });
        } else {
          const bound = refresh.get(form.get('refresh_token') ?? '');
          if (bound === undefined) return json(400, { error: 'invalid_grant' });
          if (bound !== jkt) return json(400, { error: 'invalid_dpop_proof', error_description: 'the proof does not match the key of the sign-in' });
          refresh.delete(form.get('refresh_token') ?? '');
        }
        const token = grant();
        refresh.set(token, jkt);
        return json(200, { access_token: `access-${randomUUID()}`, refresh_token: token, token_type: 'DPoP', expires_in: 900 });
      });
      return;
    }
    if (!strict) return json(200, { seat: '1001' });
    if (req.headers['x-forwarded-proto'] === 'http' || url.pathname === '/plain') return json(426, { error: 'use https' });
    const cookie = req.headers.cookie ?? '';
    if (!cookie.includes('sid=')) return json(401, { error: 'sign in' });
    if (cookie.includes('sid=outsider')) return json(403, { error: 'not yours' });
    if (url.pathname.includes('othertenant')) return json(404, { error: 'no such tenant' });
    return json(200, { seat: '1001' }, { 'strict-transport-security': 'max-age=31536000', 'x-content-type-options': 'nosniff' });
  });
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => stub.close(r));
});

const STEPS = () => `name: Security checks
steps:
  - { do: The seat call works for the signed-in user, by: script, api: http.request, with: { url: "${base}/mytenant/seat", auth: window main }, expect: { status: 200, json: { seat: "1001" } }, save: seat }
  - { do: No sign-in, by: script, security: no-token, with: { url: "${base}/mytenant/seat" } }
  - { do: Another user, by: script, security: other-user, with: { url: "${base}/mytenant/seat", as: outsider } }
  - { do: Another tenant, by: script, security: other-tenant, with: { url: "${base}/mytenant/seat", otherTenant: othertenant, auth: window main } }
  - { do: Headers, by: script, security: headers, with: { url: "${base}/mytenant/seat", auth: window main } }
  - { do: Plain http, by: script, security: plain-http, with: { url: "${base}/plain" } }
  - { do: Sign in as the mobile client, by: script, snippet: dpop.signIn, with: { ssoUrl: "${base}", timeoutMs: 15000 }, save: signIn }
  - { do: Renew with the right key, by: script, snippet: dpop.renew }
  - { do: Renew with no proof, by: script, security: dpop.missing, expect: { status: 400, error: invalid_request } }
  - { do: Renew with another key, by: script, security: dpop.wrong-key, expect: { status: 400, error: invalid_dpop_proof } }
  - { do: Renew with a used proof, by: script, security: dpop.replayed }
  - { do: Renew with an old proof, by: script, security: dpop.old-proof }
  - { do: Renew with a proof for another address, by: script, security: dpop.wrong-address }
  - { do: Renew with the right key again, by: script, snippet: dpop.renew }
`;

async function runAll(isStrict: boolean) {
  strict = isStrict;
  const session = new Session({ headed: false, slowMoMs: 0, fresh: true });
  await (await session.page('main')).context().addCookies([{ name: 'sid', value: 'owner', url: base }]);
  await (await session.page('outsider')).context().addCookies([{ name: 'sid', value: 'outsider', url: base }]);
  const file = parseStepFile(STEPS(), 'steps/security.yaml');
  const live = new LiveRun(file, {
    runsRoot: mkdtempSync(join(tmpdir(), 'alice-sec-')), headed: false, session, print: () => undefined,
    ask: { enter: async () => undefined, text: async () => '', choice: async () => 'yes' },
    vars: { target: { tenant: 'mytenant', live: false } },
  });
  const outcomes: Record<string, string> = {};
  for (let n = 1; n <= file.steps.length; n++) {
    const entry = await live.runStep(n);
    outcomes[file.steps[n - 1].do] = entry.outcome === 'pass' ? 'pass' : `fail: ${(entry.error ?? '').split('\n')[0]}`;
  }
  await live.end();
  await session.close();
  return { outcomes, log: readdirSync(live.dir).filter((f) => !f.endsWith('.png')).map((f) => readFileSync(join(live.dir, f), 'utf8')).join('\n') };
}

describe('security steps', () => {
  it('pass against a server that refuses what it should', async () => {
    const { outcomes, log } = await runAll(true);
    expect(Object.entries(outcomes).filter(([, v]) => v !== 'pass')).toEqual([]);
    expect(issued.length).toBeGreaterThan(2);
    for (const token of issued) expect(log).not.toContain(token);
    expect(log).not.toContain('"d":');
  }, 60_000);

  it('fail against a server that wrongly answers 200', async () => {
    const { outcomes } = await runAll(false);
    const failed = Object.entries(outcomes).filter(([, v]) => v !== 'pass').map(([k]) => k);
    expect(failed).toEqual([
      'No sign-in', 'Another user', 'Another tenant', 'Headers', 'Plain http',
      'Renew with no proof', 'Renew with another key', 'Renew with a used proof', 'Renew with an old proof', 'Renew with a proof for another address',
    ]);
  }, 60_000);

  it('refuses a write to a live tenant and any call to a refused tenant', async () => {
    const file = parseStepFile(`name: Guards
steps:
  - { do: Write on live, by: script, security: no-token, with: { url: "${base}/x", method: POST, body: { a: 1 } } }
  - { do: Read on live, by: script, security: no-token, with: { url: "${base}/x" } }
  - { do: Refused tenant, by: script, api: http.request, with: { url: "https://hendersondentalus0.example.test/x" } }
  - { do: Headers check with a write, by: script, security: headers, with: { url: "${base}/x", method: DELETE } }
  - { do: Refused tenant in a window, by: script, snippet: web.open, with: { url: "https://hendersondentalus0.example.test/" } }
`, 'steps/guards.yaml');
    strict = true;
    const session = new Session({ headed: false, slowMoMs: 0 });
    const live = new LiveRun(file, {
      runsRoot: mkdtempSync(join(tmpdir(), 'alice-sec-')), headed: false, session, print: () => undefined,
      ask: { enter: async () => undefined, text: async () => '', choice: async () => 'yes' },
      vars: { target: { tenant: 'waynedental', live: true } },
    });
    expect((await live.runStep(1)).error).toContain('sends only GET there');
    expect((await live.runStep(2)).outcome).toBe('pass');
    expect((await live.runStep(3)).error).toContain('never sends a request to hendersondental');
    expect((await live.runStep(4)).error).toContain('sends only GET there');
    expect((await live.runStep(5)).error).toContain('never opens hendersondental');
    await live.end();

    // The address alone marks a live tenant, in a run whose targets are a sandbox.
    const sandbox = new LiveRun(parseStepFile(`name: Hand-written live address
steps:
  - { do: Delete on a live address, by: script, security: no-token, with: { url: "https://suntory.waynedental.example.test/x", method: DELETE } }
`, 'steps/guards2.yaml'), {
      runsRoot: mkdtempSync(join(tmpdir(), 'alice-sec-')), headed: false, session, print: () => undefined,
      ask: { enter: async () => undefined, text: async () => '', choice: async () => 'yes' },
      vars: { target: { tenant: 'shihchen419', live: false } },
    });
    expect((await sandbox.runStep(1)).error).toContain('sends only GET there');
    await sandbox.end();
    await session.close();
  });
});
