import { redactBody, redactHeader, redactHeaders, redactNamed, redactUrl } from '../redact.js';
import { loadSettings } from '../settings.js';
import { clientTokens } from '../vault.js';
import type { SnippetContext } from './registry.js';

export interface Sent {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  // "window main" sends the request with the sign-in cookies of that test window; "client admin" sends the token that oauth.clientToken kept under "admin".
  auth?: string;
}

export interface Reply {
  method: string;
  url: string;
  status: number;
  headers: Record<string, string>;
  text: string;
  json: unknown;
}

export function requestOf(args: Record<string, unknown>): Sent {
  const url = args.url;
  if (typeof url !== 'string' || url === '') throw new Error('the step needs "url" under "with"');
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries((args.headers as Record<string, unknown>) ?? {})) headers[k] = String(v);
  let body: string | undefined;
  if (args.body !== undefined && args.body !== null) {
    body = typeof args.body === 'string' ? args.body : JSON.stringify(args.body);
    if (typeof args.body !== 'string' && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json';
  }
  return {
    url,
    method: typeof args.method === 'string' ? args.method.toUpperCase() : body === undefined ? 'GET' : 'POST',
    headers,
    body,
    auth: typeof args.auth === 'string' && args.auth !== '' && args.auth !== 'none' ? args.auth : undefined,
  };
}

// An attack step belongs on a sandbox tenant; on a live tenant only a read goes out, unless the step says live: allowed.
export function guard(ctx: SnippetContext, args: Record<string, unknown>, sent: Sent, attack: boolean): void {
  const url = sent.url.toLowerCase();
  const settings = loadSettings();
  for (const refused of settings.refusedTenants) if (url.includes(refused)) throw new Error(`alice never sends a request to ${refused}`);
  // The address itself counts, so a step that names a live tenant by hand meets the same rule as a live run.
  const live = (ctx.vars.target as { live?: boolean } | undefined)?.live === true || settings.liveTenants.some((t) => url.includes(t));
  if (attack && live && (sent.method ?? 'GET') !== 'GET' && args.live !== 'allowed') {
    throw new Error(`this security step sends ${sent.method} to a live tenant; alice sends only GET there unless the step says "live: allowed" under "with"`);
  }
}

export const withoutAuthorization = (headers: Record<string, string> = {}): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase() !== 'authorization'));

export async function send(ctx: SnippetContext, sent: Sent): Promise<Reply> {
  const method = sent.method ?? 'GET';
  const window = /^window\s+(\S+)$/.exec(sent.auth ?? '')?.[1];
  const client = /^client\s+(\S+)$/.exec(sent.auth ?? '')?.[1];
  if (sent.auth && !window && !client) throw new Error(`"auth" must read "window <name>" or "client <name>", such as "window main"; the step says "${sent.auth}"`);
  if (client) {
    const kept = clientTokens.get(client);
    if (!kept) throw new Error(`no token is kept under "${client}"; run an oauth.clientToken step first (a resumed run starts at that step)`);
    if (new URL(sent.url).origin !== kept.origin) throw new Error(`the token under "${client}" came from ${kept.origin}; alice sends the token to no other server`);
    sent = { ...sent, headers: { ...withoutAuthorization(sent.headers), authorization: `Bearer ${kept.token}` } };
  }
  let status: number;
  let headers: Record<string, string>;
  let text: string;
  if (window) {
    const page = await ctx.session.page(window);
    // Playwright's own error lists the request it sent, cookies included, so only its first line goes on.
    const res = await page.context().request.fetch(sent.url, { method, headers: sent.headers, data: sent.body, maxRedirects: 0, failOnStatusCode: false }).catch((e: Error) => {
      throw new Error(`${method} ${redactUrl(sent.url)} got no answer: ${e.message.split('\n')[0].replace(/^apiRequestContext\.fetch:\s*/, '')}`);
    });
    status = res.status();
    headers = res.headers();
    text = await res.text().catch(() => '');
  } else {
    const res = await fetch(sent.url, { method, headers: sent.headers, body: sent.body, redirect: 'manual' }).catch((e: Error & { cause?: { code?: string; message?: string } }) => {
      throw new Error(`${method} ${redactUrl(sent.url)} got no answer: ${e.cause?.code ?? e.cause?.message ?? e.message}`);
    });
    status = res.status;
    headers = Object.fromEntries(res.headers);
    text = await res.text();
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    // The answer is plain text; "json" checks then report a missing value.
  }
  return { method, url: sent.url, status, headers, text, json };
}

function at(value: unknown, path: string): unknown {
  let current = value;
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || !(part in (current as object))) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

// Each failed check comes back as one sentence that names the check.
export function failedChecks(reply: Reply, expect: unknown): string[] {
  const e = (expect ?? {}) as Record<string, any>;
  const failed: string[] = [];
  if (e.status !== undefined) {
    const wanted = (Array.isArray(e.status) ? e.status : [e.status]).map(Number);
    if (!wanted.includes(reply.status)) failed.push(`status: the answer is ${reply.status}; the step expects ${wanted.join(' or ')}`);
  }
  for (const [path, wanted] of Object.entries((e.json as Record<string, unknown>) ?? {})) {
    const got = at(reply.json, path);
    if (wanted === '*' ? got === undefined : JSON.stringify(got) !== JSON.stringify(wanted)) {
      failed.push(`json ${path}: the answer holds ${got === undefined ? 'no value' : JSON.stringify(redactNamed(path.split('.').at(-1) ?? '', got))}; the step expects ${wanted === '*' ? 'any value' : JSON.stringify(wanted)}`);
    }
  }
  for (const [name, wanted] of Object.entries((e.header as Record<string, unknown>) ?? {})) {
    const got = reply.headers[name.toLowerCase()];
    if (wanted === '*' ? got === undefined : got === undefined || !got.toLowerCase().includes(String(wanted).toLowerCase())) {
      failed.push(`header ${name}: the answer sends ${got === undefined ? 'no such header' : `"${redactHeader(name, got)}"`}; the step expects ${wanted === '*' ? 'the header' : `"${wanted}"`}`);
    }
  }
  if (typeof e.text === 'string' && !reply.text.includes(e.text)) failed.push(`text: the answer does not contain "${e.text}"`);
  return failed;
}

export function evidenceOf(reply: Reply, note = ''): string {
  const head = Object.entries(redactHeaders(reply.headers)).map(([k, v]) => `${k}: ${v}`).join('\n');
  return `${note === '' ? '' : `${note}\n\n`}${reply.method} ${redactUrl(reply.url)}\nstatus ${reply.status}\n${head}\n\n${redactBody(reply.text)}`;
}

export function judge(reply: Reply, expect: unknown, note = ''): { value: unknown; evidenceText: string } {
  const evidenceText = evidenceOf(reply, note);
  const failed = failedChecks(reply, expect);
  if (failed.length > 0) throw Object.assign(new Error(`${reply.method} ${redactUrl(reply.url)} failed ${failed.length} check(s):\n${failed.join('\n')}`), { evidenceText });
  // Saved values go into the run log, so the body is saved with its secrets hidden.
  let body: unknown = redactBody(reply.text);
  try {
    body = JSON.parse(body as string);
  } catch {
    // Plain text stays text.
  }
  return { value: { status: reply.status, body, headers: redactHeaders(reply.headers) }, evidenceText };
}
