import { describe, expect, it } from 'vitest';
import { redactBody, redactHeaders, redactUrl } from '../src/redact.js';
import { failedChecks } from '../src/snippets/call.js';

describe('secret hiding', () => {
  it('hides sign-in headers, token-named headers and codes inside address headers', () => {
    const out = redactHeaders({
      Authorization: 'Bearer abc.def', cookie: 'sid=1', 'x-auth-token': 'opaque-token-value', 'content-type': 'application/json',
      location: 'https://app.test/cb?code=auth-code-value&state=ok#access_token=frag-token-value',
      referer: '/back?access_token=opaque-in-referer',
    });
    expect(out['content-type']).toBe('application/json');
    const text = JSON.stringify(out);
    for (const secret of ['abc.def', 'sid=1', 'opaque-token-value', 'auth-code-value', 'frag-token-value', 'opaque-in-referer']) expect(text).not.toContain(secret);
    expect(out.location).toContain('state=ok');
  });

  it('hides secret-named values in JSON, forms, event streams and multipart bodies', () => {
    expect(redactBody('{"tokens":["one-secret","two-secret"],"session":{"refreshToken":{"value":"deep-secret"}},"seat":"1001"}')).toBe('{"tokens":"[hidden]","session":{"refreshToken":"[hidden]"},"seat":"1001"}');
    expect(redactBody('grant_type=refresh_token&refresh_token=form-secret&client_id=curve_mobile')).toBe('grant_type=refresh_token&refresh_token=[hidden]&client_id=curve_mobile');
    expect(redactBody('event: update\ndata: {"access_token":"stream-secret","n":1}')).toBe('event: update\ndata: {"access_token":"[hidden]","n":1}');
    expect(redactBody('--x\r\nContent-Disposition: form-data; name="password"\r\n\r\nmultipart-secret\r\n--x--')).not.toContain('multipart-secret');
    expect(redactUrl('https://a.test/x?password=url-secret&seat=1')).toBe('https://a.test/x?password=%5Bhidden%5D&seat=1');
  });

  it('keeps a secret out of the sentence that reports a failed check', () => {
    const reply = { method: 'GET', url: 'https://a.test/x', status: 200, headers: { 'set-cookie': 'sid=cookie-secret' }, text: '', json: { access_token: 'json-secret', seat: '1000' } };
    const failed = failedChecks(reply, { json: { access_token: 'x', seat: '1001' }, header: { 'set-cookie': 'other' } }).join('\n');
    expect(failed).not.toContain('json-secret');
    expect(failed).not.toContain('cookie-secret');
    expect(failed).toContain('"1000"');
  });
});
