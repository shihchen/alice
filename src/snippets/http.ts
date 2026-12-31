import { snippet, text } from './registry.js';

snippet(
  'http.request',
  'Send one API request and check the status. with: url, method, headers, body, expectStatus',
  async (_ctx, args) => {
    const url = text(args, 'url');
    const method = typeof args.method === 'string' ? args.method.toUpperCase() : 'GET';
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((args.headers as Record<string, unknown>) ?? {})) headers[k] = String(v);

    let body: string | undefined;
    if (args.body !== undefined) {
      body = typeof args.body === 'string' ? args.body : JSON.stringify(args.body);
      if (typeof args.body !== 'string' && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) {
        headers['content-type'] = 'application/json';
      }
    }

    const response = await fetch(url, { method, headers, body });
    const raw = await response.text();
    let parsed: unknown = raw;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // The answer is plain text; later steps read it as text.
    }

    const expected = args.expectStatus === undefined ? 200 : Number(args.expectStatus);
    // Headers stay out of the evidence because they carry tokens.
    const evidenceText = `${method} ${url}\nstatus ${response.status}\n\n${raw}`;
    if (response.status !== expected) {
      throw Object.assign(new Error(`${method} ${url} answered ${response.status}; the step expects ${expected}`), { evidenceText });
    }
    return { value: { status: response.status, body: parsed }, evidenceText };
  },
);
