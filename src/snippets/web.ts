import { allowed, pageName, snippet, text } from './registry.js';

snippet('web.open', 'Open a web address in the browser. with: url', async (ctx, args) => {
  const page = await ctx.session.page(pageName(args));
  await page.goto(allowed(text(args, 'url')));
});

snippet('web.click', 'Click the element that shows a text, or matches a selector. with: text or selector', async (ctx, args) => {
  const page = await ctx.session.page(pageName(args));
  if (typeof args.selector === 'string') await page.locator(args.selector).click();
  else await page.getByText(text(args, 'text'), { exact: true }).first().click();
});

snippet('web.fill', 'Type a value into a field. with: selector, value', async (ctx, args) => {
  const page = await ctx.session.page(pageName(args));
  await page.locator(text(args, 'selector')).fill(String(args.value ?? ''));
});

snippet('web.expectText', 'Check that the page shows a text. with: text', async (ctx, args) => {
  const page = await ctx.session.page(pageName(args));
  const wanted = text(args, 'text');
  try {
    await page.getByText(wanted).first().waitFor({ state: 'visible', timeout: 10_000 });
  } catch {
    throw new Error(`the page does not show "${wanted}"`);
  }
});

snippet('web.title', 'Read the page title, for a later step to use. with: as. saves: the title as text', async (ctx, args) => {
  const page = await ctx.session.page(pageName(args));
  return { value: await page.title() };
});

snippet(
  'web.copySignIn',
  'Copy the sign-in cookies of one window into another, so a person signs in once. with: from, as. saves: cookies (a count)',
  async (ctx, args) => {
    const from = typeof args.from === 'string' && args.from !== '' ? args.from : 'main';
    const to = pageName(args);
    if (from === to) throw new Error(`"from" and "as" both name the window "${to}"`);
    const cookies = await (await ctx.session.page(from)).context().cookies();
    if (cookies.length === 0) throw new Error(`the window "${from}" holds no cookie, so nobody has signed in there`);
    await (await ctx.session.page(to)).context().addCookies(cookies);
    return { value: { cookies: cookies.length } };
  },
);
