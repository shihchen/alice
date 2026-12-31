import { guard, judge, requestOf, send } from './call.js';
import { snippet } from './registry.js';

snippet(
  'http.request',
  'Send one API request and check the answer. with: url, method, headers, body, auth ("window main" borrows that window\'s sign-in), expect { status, json, header, text }. saves: status, body, headers',
  async (ctx, args) => {
    const sent = requestOf(args);
    guard(ctx, args, sent, false);
    const expect = args.expect ?? { status: args.expectStatus === undefined ? 200 : Number(args.expectStatus) };
    return judge(await send(ctx, sent), expect);
  },
);
