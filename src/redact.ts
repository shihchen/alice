const HIDDEN = '[hidden]';
const SECRET_HEADERS = new Set(['authorization', 'cookie', 'set-cookie', 'dpop', 'proxy-authorization', 'x-api-key', 'x-csrf-token', 'x-xsrf-token']);
const SECRET_KEY = /token|secret|password|passwd|assertion|code_verifier|client_secret|api[-_]?key|^code$|^jwt$|^dpop$|session[-_]?id/i;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;

export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) out[k] = SECRET_HEADERS.has(k.toLowerCase()) ? HIDDEN : v.replace(JWT, HIDDEN);
  return out;
}

function redactValue(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(JWT, HIDDEN);
  if (Array.isArray(value)) return value.map(redactValue);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) && v !== null && typeof v !== 'object' ? HIDDEN : redactValue(v);
    return out;
  }
  return value;
}

// A body is JSON, a form or plain text; each form hides the values whose names say they are secret.
export function redactBody(body: string): string {
  const trimmed = body.trim();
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
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (SECRET_KEY.test(k)) u.searchParams.set(k, HIDDEN);
    return u.toString().replace(JWT, HIDDEN);
  } catch {
    return url.replace(JWT, HIDDEN);
  }
}
