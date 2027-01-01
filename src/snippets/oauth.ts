import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { redactBody } from '../redact.js';
import { clientTokens, keys, sessions } from '../vault.js';
import { evidenceOf, failedChecks, guard, requestOf, send, withoutAuthorization } from './call.js';
import { snippet, text } from './registry.js';
import { securityCheck } from './security.js';

// The secret travels from AWS into memory and on to the token request; no value of it reaches a log or a saved value.
function awsSecret(from: Record<string, unknown>): Promise<string> {
  const id = text(from, 'id');
  const key = text(from, 'key');
  const args = ['secretsmanager', 'get-secret-value', '--secret-id', id, '--query', 'SecretString', '--output', 'text'];
  if (typeof from.profile === 'string' && from.profile !== '') args.push('--profile', from.profile);
  if (typeof from.region === 'string' && from.region !== '') args.push('--region', from.region);
  return new Promise((resolve, reject) => {
    execFile('aws', args, { timeout: 30_000, maxBuffer: 1_000_000 }, (error, stdout, stderr) => {
      if (error) return reject(new Error(`the aws command could not read the secret "${id}": ${(stderr || error.message).trim().split('\n').at(-1)}`));
      let value: unknown;
      try {
        value = (JSON.parse(stdout) as Record<string, unknown>)[key];
      } catch {
        return reject(new Error(`the secret "${id}" is not a JSON list of keys`));
      }
      if (typeof value !== 'string' || value === '') return reject(new Error(`the secret "${id}" has no key "${key}"`));
      resolve(value);
    });
  });
}

snippet(
  'oauth.clientToken',
  'Get a token for a client that signs in with its own secret, and keep the token in memory; a later API or security step sends the token with auth: "client <name>". with: ssoUrl, clientId, scope, secret ({{env.NAME}}) or awsSecret { id, key, profile, region }, name (admin). saves: name, tokenType, expiresIn, scope',
  async (ctx, args) => {
    const tokenUrl = `${text(args, 'ssoUrl').replace(/\/+$/, '')}/connect/token`;
    const clientId = text(args, 'clientId');
    const name = typeof args.name === 'string' && args.name !== '' ? args.name : 'admin';
    // A client's own token can change a tenant's settings, so a live tenant gets one only when the step says live: allowed.
    guard(ctx, args, { url: tokenUrl, method: 'POST' }, true);
    const fromAws = args.awsSecret as Record<string, unknown> | undefined;
    if (fromAws !== undefined && (fromAws === null || typeof fromAws !== 'object')) throw new Error('"awsSecret" needs id and key lines');
    const secret = fromAws ? await awsSecret(fromAws) : text(args, 'secret');
    const form: Record<string, string> = { grant_type: 'client_credentials', client_id: clientId, client_secret: secret };
    if (typeof args.scope === 'string' && args.scope !== '') form.scope = args.scope;
    const res = await fetch(tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString(), redirect: 'manual' }).catch((e: Error & { cause?: { code?: string } }) => {
      throw new Error(`POST ${tokenUrl} got no answer: ${e.cause?.code ?? e.message}`);
    });
    // A server can repeat what it was sent, so the secret is cut out of every text that alice keeps.
    const raw = (await res.text()).split(secret).join('[hidden]');
    let json: Record<string, any> = {};
    try {
      json = JSON.parse(raw);
    } catch {
      // The server answered with something else; the status still tells the result.
    }
    const evidenceText = `Token request for the client ${clientId}.\nstatus ${res.status}\n${redactBody(raw)}`;
    if (res.status !== 200 || typeof json.access_token !== 'string') {
      throw Object.assign(new Error(`the token request for ${clientId} answered ${res.status} ${json.error ?? ''}`.trim()), { evidenceText });
    }
    clientTokens.set(name, { token: json.access_token, type: String(json.token_type ?? 'Bearer'), origin: new URL(tokenUrl).origin });
    return { value: { name, tokenType: json.token_type, expiresIn: json.expires_in, scope: json.scope }, evidenceText };
  },
);

securityCheck(
  'bad-token',
  'Send the call with a kept client token whose signature is changed, and expect 401. with: url, method, headers, body, auth ("client <name>")',
  async (ctx, args) => {
    const sent = requestOf(args);
    guard(ctx, args, sent, true);
    const name = /^client\s+(\S+)$/.exec(sent.auth ?? '')?.[1];
    if (!name) throw new Error('the step needs auth: "client <name>" under "with", the kept token that alice changes');
    const kept = clientTokens.get(name);
    if (!kept) throw new Error(`no token is kept under "${name}"; run an oauth.clientToken step first (a resumed run starts at that step)`);
    if (new URL(sent.url).origin !== kept.origin) throw new Error(`the token under "${name}" came from ${kept.origin}; alice sends the token to no other server`);
    const [head, body, signature = ''] = kept.token.split('.');
    if (!body) throw new Error('the kept token is not a signed token with three parts, so alice cannot change its signature');
    const forged = `${head}.${body}.${signature.split('').reverse().join('')}x`;
    const reply = await send(ctx, { ...sent, auth: undefined, headers: { ...withoutAuthorization(sent.headers), authorization: `Bearer ${forged}` } });
    const expect = (args.expect as Record<string, unknown> | undefined) ?? { status: 401 };
    const evidenceText = evidenceOf(reply, 'Security check: a token whose signature is changed');
    const failed = failedChecks(reply, expect);
    if (failed.length > 0) throw Object.assign(new Error(`the server did not refuse a token whose signature is changed\n${failed.join('\n')}`), { evidenceText });
    return { value: { status: reply.status, refusedBy: `status ${reply.status}` }, evidenceText };
  },
);

// RFC 7638: the name of a key is the hash of its public parts in a fixed order.
function thumbprint(jwk: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })).digest('base64url');
}

snippet(
  'dpop.readToken',
  'Read the kept access token of a dpop.signIn and report whether the token names the key of that sign-in. with: session (mobile), key (mine), bound (true or false; the step fails on the other), lifetime (seconds; the step fails on another). saves: bound, clientId, scope, lifetime (seconds)',
  async (_ctx, args) => {
    const sessionName = typeof args.session === 'string' && args.session !== '' ? args.session : 'mobile';
    const keyName = typeof args.key === 'string' && args.key !== '' ? args.key : 'mine';
    const kept = sessions.get(sessionName);
    if (!kept?.accessToken) throw new Error(`no access token is kept under "${sessionName}"; run a dpop.signIn step first`);
    const key = keys.get(keyName);
    if (!key) throw new Error(`alice holds no key named "${keyName}"`);
    let claims: Record<string, any>;
    try {
      claims = JSON.parse(Buffer.from(kept.accessToken.split('.')[1] ?? '', 'base64url').toString());
    } catch {
      throw new Error('the kept access token is not a readable signed token');
    }
    const named = claims.cnf?.jkt;
    const bound = typeof named === 'string' && named === thumbprint(key.jwk);
    const value = {
      bound,
      clientId: claims.client_id,
      scope: Array.isArray(claims.scope) ? claims.scope.join(' ') : claims.scope,
      lifetime: typeof claims.exp === 'number' && typeof claims.iat === 'number' ? claims.exp - claims.iat : undefined,
    };
    const evidenceText = `The access token ${named === undefined ? 'names no key (no cnf.jkt)' : bound ? `names the key "${keyName}"` : 'names another key'}.\nclient ${value.clientId}, lifetime ${value.lifetime} s`;
    if (args.bound !== undefined && String(args.bound) !== String(bound)) {
      throw Object.assign(new Error(`the access token ${bound ? 'names' : 'does not name'} the key "${keyName}"; the step expects bound ${args.bound}`), { evidenceText });
    }
    if (args.lifetime !== undefined && Number(args.lifetime) !== value.lifetime) {
      throw Object.assign(new Error(`the access token lives ${value.lifetime} seconds; the step expects ${args.lifetime}`), { evidenceText });
    }
    return { value, evidenceText };
  },
);
