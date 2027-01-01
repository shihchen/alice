const HIDDEN = '[hidden]';
const SECRET_HEADERS = new Set(['authorization', 'cookie', 'set-cookie', 'dpop', 'proxy-authorization', 'x-api-key', 'x-csrf-token', 'x-xsrf-token']);
const SECRET_KEY = /token|secret|password|passwd|assertion|code_verifier|client_secret|api[-_]?key|^code$|^jwt$|^dpop$|session[-_]?id/i;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;

export function isSecretName(name: string): boolean {
  return SECRET_HEADERS.has(name.toLowerCase()) || SECRET_KEY.test(name);
}

export function redactHeader(name: string, value: string): string {
  if (isSecretName(name)) return HIDDEN;
  // Location and Referer carry whole addresses, whose query can hold a code or a token.
  return /^https?:\/\/|^[a-z][a-z0-9+.-]*:\/\/|^\/.*\?/i.test(value) ? redactUrl(value) : value.replace(JWT, HIDDEN);
}

export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) out[k] = redactHeader(k, v);
  return out;
}

export function redactNamed(name: string, value: unknown): unknown {
  return SECRET_KEY.test(name) ? HIDDEN : redactValue(value);
}

function redactValue(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(JWT, HIDDEN);
  if (Array.isArray(value)) return value.map(redactValue);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) && v !== null && v !== '' ? HIDDEN : redactValue(v);
    return out;
  }
  return value;
}

// A body is JSON, a form or plain text; each form hides the values whose names say they are secret.
export function redactBody(body: string): string {
  const trimmed = body.trim();
  if (/content-disposition:\s*form-data/i.test(body)) return '[a multipart form; alice keeps no part of it]';
  if (/^(data|event|id|retry):/m.test(trimmed) && /^data:/m.test(trimmed)) {
    return trimmed.split('\n').map((line) => (line.startsWith('data:') ? `data: ${redactBody(line.slice(5))}` : line)).join('\n');
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.stringify(redactValue(JSON.parse(trimmed)));
    } catch {
      // Not JSON after all; the text rules below still apply.
    }
  }
  if (/^[^\s=&]+=[^&]*(&[^\s=&]+=[^&]*)*$/.test(trimmed)) {
    return trimmed
      .split('&')
      .map((pair) => {
        const [k, ...rest] = pair.split('=');
        return SECRET_KEY.test(decodeURIComponent(k)) ? `${k}=${HIDDEN}` : `${k}=${rest.join('=').replace(JWT, HIDDEN)}`;
      })
      .join('&');
  }
  return body.replace(JWT, HIDDEN);
}

const PREFIXED_KEY = /(?<![A-Za-z0-9])((?:sk|pk|rk|whsec)_(?:live_|test_)?|gh[pousr]_|github_pat_|xox[abprs]-)[A-Za-z0-9+/=_-]{8,}/g;
const KUBE_SECRET = /\\?["']?\bkind\\?["']?\s*:\s*\\?["']?Secret\b/;
// Each name starts where a word starts; without that rule one long unbroken word takes minutes.
const LONE_JWT = /(?<![\w-])eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g;
const HARMLESS = /^code$|secret_?name$|secret_?ref$|^automount|expir|_?ttl$/i;
type Mask = (text: string) => string;

function namesSecret(name: string): boolean {
  return isSecretName(name) && !HARMLESS.test(name);
}

function redactText(text: string): string {
  const hide = (whole: string, lead: string, name: string, sign: string): string => (namesSecret(name) ? `${lead}${name}${sign}${HIDDEN}` : whole);
  return text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN)
    .replace(/^([ \t]*(?:- )?["']?)([\w.-]+)(["']?[ \t]*:[ \t]*)[|>][-+\d]*[ \t]*\n((?:[ \t]+.*(?:\n|$)|\n)+)/gm, (block, lead, name, colon) => (namesSecret(name) ? `${lead}${name}${colon}${HIDDEN}\n` : block))
    .replace(/^([ \t]*(?:[->] )?["']?)([\w.-]+)(["']?[ \t]*(?::[ \t]+|\|[ \t]*))(\S.*)$/gm, hide)
    .replace(/(\bname:[ \t]*["']?)([\w.-]+)(["']?[ \t]*\n[ \t]*value:[ \t]*)(\S.*)/g, hide)
    .replace(/(\bvalue:[ \t]*)(\S.*)(\n[ \t]*name:[ \t]*["']?)([\w.-]+)/g, (pair, lead, _value, middle, name) => (namesSecret(name) ? `${lead}${HIDDEN}${middle}${name}` : pair))
    .replace(/(?<![\w.-])()([\w.-]+)([ \t]*=[ \t]*)("[^"\n]*"|'[^'\n]*'|[^\s&]+)/g, hide)
    .replace(/(\bset[ \t]+-\w+[ \t]+|(?<![\w-])--)([\w.-]+)([ \t]+)(\S+)/g, hide)
    .replace(/\b(Bearer[ \t]+)(?=\S*\d)[\w.~+/=-]{8,}/gi, `$1${HIDDEN}`)
    .replace(/(:\/\/[^\s/:@]*:)[^\s/@]+@/g, `$1${HIDDEN}@`)
    .replace(LONE_JWT, HIDDEN)
    .replace(PREFIXED_KEY, `$1${HIDDEN}`);
}

function redactDeep(value: unknown, mask: Mask): unknown {
  if (typeof value === 'string') return redactOutput(value, mask);
  if (typeof value === 'number') return mask(String(value)) === String(value) ? value : HIDDEN;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, mask));
  if (value === null || typeof value !== 'object') return value;
  const all = value as Record<string, unknown>;
  const pair = typeof all.name === 'string' && namesSecret(all.name);
  return Object.fromEntries(Object.entries(all).map(([k, v]) => [k, v !== null && v !== '' && typeof v !== 'boolean' && (namesSecret(k) || (pair && k === 'value')) ? HIDDEN : redactDeep(v, mask)]));
}

// A log line can hold a few words before its JSON.
function redactJson(text: string, mask: Mask): string | undefined {
  const at = text.search(/[{[]/);
  if (at < 0 || !/[}\]]/.test(text.trimEnd().slice(-1))) return undefined;
  for (const start of new Set([at, text.indexOf('{')])) {
    if (start < 0) continue;
    try {
      return mask(redactText(text.slice(0, start))) + JSON.stringify(redactDeep(JSON.parse(text.slice(start)), mask));
    } catch {
      // No JSON starts there.
    }
  }
  return undefined;
}

// A command prints JSON, one JSON object a line, YAML, or lines such as NAME=value. "mask" hides the values that alice knows are secret.
export function redactOutput(out: string, mask: Mask = (text) => text): string {
  // The keys of a Kubernetes Secret have harmless names, such as tls.key, so no part of one is kept.
  if (KUBE_SECRET.test(out)) return '[hidden: the output holds a Kubernetes Secret]';
  return redactJson(out, mask) ?? redactText(out.split('\n').map((line) => redactJson(line, mask) ?? mask(line)).join('\n'));
}

export function redactUrl(url: string): string {
  try {
    const relative = url.startsWith('/');
    const u = new URL(url, 'http://relative.invalid');
    for (const k of [...u.searchParams.keys()]) if (SECRET_KEY.test(k)) u.searchParams.set(k, HIDDEN);
    if (u.hash.includes('=')) {
      const hash = new URLSearchParams(u.hash.slice(1));
      for (const k of [...hash.keys()]) if (SECRET_KEY.test(k)) hash.set(k, HIDDEN);
      u.hash = hash.toString();
    }
    const out = relative ? `${u.pathname}${u.search}${u.hash}` : u.toString();
    return out.replace(JWT, HIDDEN);
  } catch {
    return url.replace(JWT, HIDDEN);
  }
}
