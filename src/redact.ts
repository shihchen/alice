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
