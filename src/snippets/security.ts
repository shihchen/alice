import { evidenceOf, failedChecks, guard, judge, requestOf, send, type Reply } from './call.js';
import { pageName, snippet, type SnippetContext, type SnippetReturn } from './registry.js';

type Check = (ctx: SnippetContext, args: Record<string, unknown>) => Promise<SnippetReturn | void>;

// A security check is a snippet named security.<check>; a step names one with "security: <check>".
export function securityCheck(name: string, about: string, run: Check): void {
  snippet(`security.${name}`, about, run);
}

const signInPage = (reply: Reply): boolean => reply.status >= 300 && reply.status < 400 && /login|signin|sign-in|connect\/authorize/i.test(reply.headers.location ?? '');

// The server refuses when it answers one of the expected statuses, or sends the caller to the sign-in page.
function refused(reply: Reply, args: Record<string, unknown>, statuses: number[], what: string): SnippetReturn {
  const expect = (args.expect as Record<string, unknown> | undefined) ?? { status: statuses };
  const note = `Security check: ${what}`;
  if (args.expect === undefined && signInPage(reply)) {
    return { value: { status: reply.status, refusedBy: 'a redirect to the sign-in page' }, evidenceText: evidenceOf(reply, note) };
  }
  const failed = failedChecks(reply, expect);
  if (failed.length > 0) {
    throw Object.assign(new Error(`the server did not refuse: ${what}\n${failed.join('\n')}`), { evidenceText: evidenceOf(reply, note) });
  }
  return { value: { status: reply.status, refusedBy: `status ${reply.status}` }, evidenceText: evidenceOf(reply, note) };
}

const withoutSignIn = (headers: Record<string, string> = {}): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).filter(([k]) => !['authorization', 'cookie', 'dpop'].includes(k.toLowerCase())));

securityCheck('no-token', 'Send the call with no sign-in and expect 401, or a redirect to the sign-in page. with: url, method, headers, body', async (ctx, args) => {
  const sent = requestOf(args);
  guard(ctx, args, sent, true);
  const reply = await send(ctx, { ...sent, auth: undefined, headers: withoutSignIn(sent.headers) });
  return refused(reply, args, [401], 'a caller with no sign-in');
});

securityCheck('other-user', 'Send the call with the sign-in of another window and expect 403 or 404. with: url, method, headers, body, as (the other window)', async (ctx, args) => {
  const sent = requestOf(args);
  guard(ctx, args, sent, true);
  const other = pageName(args);
  if (other === 'main' && args.as === undefined) throw new Error('the step needs "as" under "with": the window of the user who must be refused, such as "as: outsider"');
  const cookies = await (await ctx.session.page(other)).context().cookies(sent.url);
  if (cookies.length === 0) throw new Error(`the window "${other}" holds no sign-in for this address; sign in there as the other user first`);
  const reply = await send(ctx, { ...sent, auth: `window ${other}`, headers: withoutSignIn(sent.headers) });
  return refused(reply, args, [403, 404], `the user of the window "${other}"`);
});

securityCheck('other-tenant', "Send the call with another tenant's name in the address and expect 403 or 404. with: url, otherTenant, method, headers, body, auth", async (ctx, args) => {
  const tenant = (ctx.vars.target as { tenant?: string } | undefined)?.tenant;
  const other = args.otherTenant;
  if (!tenant) throw new Error('the run has no browser tenant, so alice cannot swap the tenant in the address');
  if (typeof other !== 'string' || other === '') throw new Error('the step needs "otherTenant" under "with"');
  const sent = requestOf(args);
  if (!sent.url.includes(tenant)) throw new Error(`the address does not name the tenant "${tenant}"`);
  // Only the path, the query and the body change: the request still goes to this run's own server.
  const u = new URL(sent.url);
  const swapped = { ...sent, url: `${u.origin}${(u.pathname + u.search).split(tenant).join(other)}`, body: sent.body?.split(tenant).join(other) };
  if (swapped.url === sent.url && swapped.body === sent.body) throw new Error(`the tenant "${tenant}" appears only in the server name, so this call names no tenant that alice can swap`);
  guard(ctx, args, swapped, true);
  return refused(await send(ctx, swapped), args, [403, 404], `a call that names the tenant "${other}"`);
});

securityCheck('plain-http', 'Send the call over http:// and expect a refusal or a redirect to https://. with: url', async (ctx, args) => {
  const sent = requestOf(args);
  guard(ctx, args, sent, true);
  const plain = sent.url.replace(/^https:/, 'http:');
  guard(ctx, args, { url: plain, method: 'GET' }, true);
  let reply: Reply;
  try {
    reply = await send(ctx, { url: plain, method: 'GET' });
  } catch (e) {
    return { value: { refusedBy: 'no connection over http' }, evidenceText: `GET ${plain}\nno connection: ${(e as Error).message}` };
  }
  const location = reply.headers.location ?? '';
  if (reply.status >= 300 && reply.status < 400 && location.startsWith('https://')) {
    return { value: { status: reply.status, refusedBy: 'a redirect to https' }, evidenceText: evidenceOf(reply) };
  }
  return refused(reply, args, [400, 403, 404, 426], 'a call over plain http');
});

securityCheck('headers', 'Check that the answer carries the headers that the step lists. with: url, auth, expect { header }', async (ctx, args) => {
  const sent = requestOf(args);
  guard(ctx, args, sent, true);
  const expect = (args.expect as Record<string, unknown> | undefined) ?? { header: { 'strict-transport-security': '*', 'x-content-type-options': 'nosniff' } };
  return judge(await send(ctx, sent), expect, 'Security check: the answer carries the expected headers');
});

securityCheck('cookie-flags', 'Check that the cookies of a window carry Secure, HttpOnly and SameSite. with: url, as, names (only these), skip (not these)', async (ctx, args) => {
  const sent = requestOf(args);
  const only = Array.isArray(args.names) ? args.names.map(String) : undefined;
  const skip = Array.isArray(args.skip) ? args.skip.map(String) : [];
  const cookies = (await (await ctx.session.page(pageName(args))).context().cookies(sent.url)).filter((c) => (only ? only.includes(c.name) : !skip.includes(c.name)));
  if (cookies.length === 0) throw new Error(`the window "${pageName(args)}" holds no cookie for this address; sign in there first`);
  const lines = cookies.map((c) => `${c.name}  domain ${c.domain}  Secure ${c.secure}  HttpOnly ${c.httpOnly}  SameSite ${c.sameSite}`);
  const weak = cookies.flatMap((c) => {
    const lacks = [!c.secure && 'Secure', !c.httpOnly && 'HttpOnly', c.sameSite === 'None' && 'SameSite=Lax or Strict'].filter(Boolean);
    return lacks.length > 0 ? [`${c.name} lacks ${lacks.join(' and ')}`] : [];
  });
  const evidenceText = `Security check: cookie flags for ${sent.url}\n\n${lines.join('\n')}`;
  if (weak.length > 0) throw Object.assign(new Error(`${weak.length} cookie(s) are weak:\n${weak.join('\n')}`), { evidenceText });
  return { value: { cookies: cookies.map((c) => c.name) }, evidenceText };
});
