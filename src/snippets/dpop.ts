import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { redactBody } from '../redact.js';
import { keys, sessions, type TokenSession } from '../vault.js';
import { guard } from './call.js';
import { allowed, pageName, snippet, text, type SnippetContext, type SnippetReturn } from './registry.js';
import { securityCheck } from './security.js';

const b64 = (data: Buffer | string): string => Buffer.from(data).toString('base64url');

function keyNamed(name: string) {
  let key = keys.get(name);
  if (!key) {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const { kty, crv, x, y } = pair.publicKey.export({ format: 'jwk' });
    key = { privateKey: pair.privateKey, jwk: { kty, crv, x, y } };
    keys.set(name, key);
  }
  return key;
}

export interface ProofOptions {
  url: string;
  method?: string;
  nonce?: string;
  iat?: number;
  jti?: string;
}

// RFC 9449: a signed note that names the method, the address and the time, with the public key in its header.
export function proof(keyName: string, o: ProofOptions): string {
  const key = keyNamed(keyName);
  const head = { typ: 'dpop+jwt', alg: 'ES256', jwk: key.jwk };
  const body: Record<string, unknown> = { jti: o.jti ?? randomUUID(), htm: o.method ?? 'POST', htu: o.url, iat: o.iat ?? Math.floor(Date.now() / 1000) };
  if (o.nonce) body.nonce = o.nonce;
  const signing = `${b64(JSON.stringify(head))}.${b64(JSON.stringify(body))}`;
  return `${signing}.${b64(sign('sha256', Buffer.from(signing), { key: key.privateKey, dsaEncoding: 'ieee-p1363' }))}`;
}

interface TokenReply {
  status: number;
  json: Record<string, any>;
  nonce?: string;
  raw: string;
}

async function tokenCall(url: string, form: Record<string, string>, dpop?: string): Promise<TokenReply> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...(dpop ? { DPoP: dpop } : {}) },
    body: new URLSearchParams(form).toString(),
  });
  const raw = await res.text();
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(raw);
  } catch {
    // The server answered with something else; the status still tells the result.
  }
  return { status: res.status, json, nonce: res.headers.get('dpop-nonce') ?? undefined, raw };
}

// A server that wants a nonce answers once with use_dpop_nonce; the second try carries the nonce and keeps the step's own defect.
async function tokenWithNonce(url: string, form: Record<string, string>, makeProof: (nonce?: string) => string | undefined): Promise<TokenReply & { proofSent?: string }> {
  let sent = makeProof();
  let reply = await tokenCall(url, form, sent);
  if (reply.status === 400 && reply.json.error === 'use_dpop_nonce' && reply.nonce && sent !== undefined) {
    sent = makeProof(reply.nonce);
    reply = await tokenCall(url, form, sent);
  }
  return { ...reply, proofSent: sent };
}

const describe = (r: TokenReply): string => `status ${r.status}\n${redactBody(r.raw)}`;

function sessionNamed(args: Record<string, unknown>): { name: string; s: TokenSession } {
  const name = typeof args.session === 'string' && args.session !== '' ? args.session : 'mobile';
  const s = sessions.get(name);
  if (!s) throw new Error(`no sign-in is kept under "${name}"; run a dpop.signIn step first`);
  return { name, s };
}

snippet(
  'dpop.signIn',
  'Sign in as a mobile client with a key that alice makes, and keep the tokens in memory. with: ssoUrl, clientId, redirectUri, scopes, key, session, as, timeoutMs. saves: tokenType, expiresIn, session, key',
  async (ctx, args) => {
    const sso = text(args, 'ssoUrl').replace(/\/+$/, '');
    const clientId = typeof args.clientId === 'string' ? args.clientId : 'curve_mobile';
    const redirectUri = typeof args.redirectUri === 'string' ? args.redirectUri : 'curvemobile-qa:///oauth2/callback';
    const scope = typeof args.scopes === 'string' ? args.scopes : 'openid profile email offline_access curve';
    const keyName = typeof args.key === 'string' ? args.key : 'mine';
    const sessionName = typeof args.session === 'string' ? args.session : 'mobile';
    const timeout = Number(args.timeoutMs ?? 180_000);
    const tokenUrl = `${sso}/connect/token`;
    guard(ctx, args, { url: tokenUrl, method: 'POST' }, true);

    const verifier = b64(randomBytes(32));
    const state = b64(randomBytes(12));
    const authorize = `${sso}/connect/authorize?${new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope, state,
      code_challenge: b64(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256',
    })}`;

    const page = await ctx.session.page(pageName(args));
    // The app's own address scheme opens no page, so alice reads the code off the redirect that the browser receives.
    const landed = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`nobody finished the sign-in in the window within ${timeout / 1000} seconds`)), timeout);
      const seen = (url: string) => {
        if (!url.startsWith(redirectUri)) return;
        clearTimeout(timer);
        resolve(url);
      };
      page.context().on('request', (r) => seen(r.url()));
      page.context().on('response', (r) => seen(r.headers().location ?? ''));
      page.on('framenavigated', (f) => seen(f.url()));
    });
    await page.goto(allowed(authorize)).catch(() => undefined);
    const back = new URL(await landed);
    if (back.searchParams.get('state') !== state) throw new Error('the sign-in came back with another state value');
    const code = back.searchParams.get('code');
    if (!code) throw new Error(`the sign-in came back with no code: ${back.searchParams.get('error') ?? 'no error named'}`);

    const reply = await tokenWithNonce(
      tokenUrl,
      { grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier },
      (nonce) => proof(keyName, { url: tokenUrl, nonce }),
    );
    if (reply.status !== 200 || !reply.json.refresh_token) {
      throw Object.assign(new Error(`the token request answered ${reply.status} and gave no refresh token`), { evidenceText: describe(reply) });
    }
    sessions.set(sessionName, { tokenUrl, clientId, refreshToken: reply.json.refresh_token, accessToken: reply.json.access_token });
    const value = { tokenType: reply.json.token_type, expiresIn: reply.json.expires_in, session: sessionName, key: keyName };
    return { value, evidenceText: `Signed in as ${clientId} with the key "${keyName}".\n${describe(reply)}` };
  },
);

type Variant = 'right' | 'missing' | 'wrong-key' | 'replayed' | 'old-proof' | 'wrong-address';

async function renew(ctx: SnippetContext, args: Record<string, unknown>, variant: Variant): Promise<TokenReply> {
  const { s } = sessionNamed(args);
  guard(ctx, args, { url: s.tokenUrl, method: 'POST' }, variant !== 'right');
  const keyName = typeof args.key === 'string' ? args.key : 'mine';
  const form = { grant_type: 'refresh_token', refresh_token: s.refreshToken, client_id: s.clientId };
  const make: Record<Variant, (nonce?: string) => string | undefined> = {
    right: (nonce) => proof(keyName, { url: s.tokenUrl, nonce }),
    missing: () => undefined,
    'wrong-key': (nonce) => proof(`${keyName}-stranger`, { url: s.tokenUrl, nonce }),
    replayed: () => s.lastProof,
    'old-proof': (nonce) => proof(keyName, { url: s.tokenUrl, nonce, iat: Math.floor(Date.now() / 1000) - Number(args.ageSeconds ?? 3600) }),
    'wrong-address': (nonce) => proof(keyName, { url: `${new URL(s.tokenUrl).origin}/connect/userinfo`, nonce }),
  };
  if (variant === 'replayed' && !s.lastProof) throw new Error('no renewal has passed yet, so alice has no used proof to send again; run a dpop.renew step first');
  const reply = await tokenWithNonce(s.tokenUrl, form, make[variant]);
  if (reply.status === 200 && reply.json.refresh_token) {
    // The server hands out a new refresh token with each renewal; later steps must send the new one.
    s.refreshToken = reply.json.refresh_token;
    s.accessToken = reply.json.access_token;
    if (variant === 'right') s.lastProof = reply.proofSent;
  }
  return reply;
}

snippet('dpop.renew', 'Renew the kept sign-in with its own key and expect a new access token. with: session, key. saves: status, tokenType, expiresIn', async (ctx, args) => {
  const reply = await renew(ctx, args, 'right');
  if (reply.status !== 200 || !reply.json.access_token) {
    throw Object.assign(new Error(`the renewal with the right key answered ${reply.status} ${reply.json.error ?? ''}`.trim()), { evidenceText: describe(reply) });
  }
  return { value: { status: 200, tokenType: reply.json.token_type, expiresIn: reply.json.expires_in }, evidenceText: `Renewal with the right key.\n${describe(reply)}` };
});

function refusal(variant: Variant, what: string, about: string): void {
  securityCheck(`dpop.${variant}`, about, async (ctx, args): Promise<SnippetReturn> => {
    const reply = await renew(ctx, args, variant);
    const expect = (args.expect as { status?: number | number[]; error?: string } | undefined) ?? {};
    const statuses = (Array.isArray(expect.status) ? expect.status : [expect.status ?? 400]).map(Number);
    const evidenceText = `Security check: a renewal ${what}.\n${describe(reply)}`;
    const problems: string[] = [];
    if (!statuses.includes(reply.status)) problems.push(`the answer is ${reply.status}; the step expects ${statuses.join(' or ')}`);
    if (reply.json.access_token) problems.push('the answer holds a new access token');
    if (expect.error !== undefined && reply.json.error !== expect.error) problems.push(`the error reads "${reply.json.error}"; the step expects "${expect.error}"`);
    if (problems.length > 0) throw Object.assign(new Error(`the server did not refuse a renewal ${what}:\n${problems.join('\n')}`), { evidenceText });
    return { value: { status: reply.status, error: reply.json.error, description: reply.json.error_description }, evidenceText };
  });
}

refusal('missing', 'with no proof', 'Renew the kept sign-in with no DPoP proof and expect a refusal. with: session, expect { status, error }');
refusal('wrong-key', 'signed by another key', 'Renew the kept sign-in with a proof from another key and expect a refusal. with: session, key, expect { status, error }');
refusal('replayed', 'with a proof that was used before', 'Renew the kept sign-in with the proof of the last passed renewal and expect a refusal. with: session, expect { status, error }');
refusal('old-proof', 'with a proof dated in the past', 'Renew the kept sign-in with a proof dated one hour ago and expect a refusal. with: session, key, ageSeconds, expect { status, error }');
refusal('wrong-address', 'with a proof made for another address', 'Renew the kept sign-in with a proof that names another address and expect a refusal. with: session, key, expect { status, error }');
