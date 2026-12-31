import { pageName, snippet, text } from './registry.js';

snippet('web.open', 'Open a web address in the browser. with: url', async (ctx, args) => {
  const page = await ctx.session.page(pageName(args));
  await page.goto(text(args, 'url'));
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

snippet('web.title', 'Read the page title, for a later step to use.', async (ctx, args) => {
  const page = await ctx.session.page(pageName(args));
  return { value: await page.title() };
});
