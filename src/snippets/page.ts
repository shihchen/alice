import type { Locator, Page, Response } from 'playwright';
import { pageName, type SnippetContext } from './registry.js';

export const at = (page: Page, id: string): Locator => page.locator(`[data-testid="${id}"]`);

export const pageOf = (ctx: SnippetContext, args: Record<string, unknown>): Promise<Page> => ctx.session.page(pageName(args));

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function ms(args: Record<string, unknown>, fallback: number, key = 'timeoutMs'): number {
  const v = args[key] === undefined ? fallback : Number(args[key]);
  if (!Number.isFinite(v) || v < 0) throw new Error(`"${key}" must be a number`);
  return v;
}

export async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, timeoutMs: number, everyMs = 250): Promise<{ ok: boolean; last: T }> {
  const deadline = Date.now() + timeoutMs;
  let last = await read();
  while (!done(last) && Date.now() < deadline) {
    await sleep(everyMs);
    last = await read();
  }
  return { ok: done(last), last };
}

export const shows = (locator: Locator, timeoutMs: number): Promise<boolean> =>
  locator.first().waitFor({ state: 'visible', timeout: timeoutMs }).then(() => true, () => false);

// locator.or() with first() waits for the first match in the page even while that match is hidden, so each one is asked on its own.
export async function firstShown(locators: Locator[], timeoutMs: number): Promise<Locator | undefined> {
  const got = await until(async () => {
    for (const l of locators) if (await l.first().isVisible()) return l;
    return undefined;
  }, (l) => l !== undefined, timeoutMs, 100);
  return got.last;
}

// An answer from an earlier press can still be on the page, so an old one counts again only after the server replied to this press.
export async function answerTo(page: Page, press: () => Promise<void>, answers: Record<string, () => Promise<boolean>>, timeoutMs: number): Promise<string> {
  const old = new Set<string>();
  for (const [name, seen] of Object.entries(answers)) if (await seen()) old.add(name);
  let repliedAt = 0;
  const onResponse = (r: Response) => {
    if (r.request().method() === 'POST') repliedAt = Date.now();
  };
  page.on('response', onResponse);
  try {
    await press();
    const got = await until(async () => {
      for (const [name, seen] of Object.entries(answers)) if ((await seen()) && (!old.has(name) || (repliedAt > 0 && Date.now() - repliedAt > 1_000))) return name;
      return '';
    }, (v) => v !== '', timeoutMs, 100);
    return got.last;
  } finally {
    page.off('response', onResponse);
  }
}

export const gone = (locator: Locator, timeoutMs: number): Promise<boolean> =>
  locator.first().waitFor({ state: 'hidden', timeout: timeoutMs }).then(() => true, () => false);

export async function need(locator: Locator, timeoutMs: number, otherwise: string): Promise<void> {
  if (!(await shows(locator, timeoutMs))) throw new Error(otherwise);
}

export const exactly = (text: string): RegExp => new RegExp(`^\\s*${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`);

export const squeeze = (text: string): string => text.split(/\s+/).filter(Boolean).join(' ');

export function list(args: Record<string, unknown>, key: string): string[] {
  const v = args[key];
  const items = (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : typeof v === 'number' ? [v] : []).map((x) => String(x).trim()).filter(Boolean);
  if (items.length === 0) throw new Error(`the snippet needs "${key}" under "with"`);
  return items;
}

// YAML reads an unquoted extension such as 1001 as a number.
export function word(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if ((typeof v !== 'string' && typeof v !== 'number') || v === '') throw new Error(`the snippet needs "${key}" under "with"`);
  return String(v);
}
