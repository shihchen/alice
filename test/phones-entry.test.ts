import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newSession, runner, Stub } from './stub.js';
import { PAGE } from './suntory-page.js';

vi.setConfig({ testTimeout: 20_000 });

let stub: Stub;
const session = newSession();
const run = runner(session);
const reload = async () => {
  const page = await session.page();
  await page.goto(stub.url);
  return page;
};

beforeAll(async () => {
  stub = await Stub.start(() => ({ html: PAGE }));
});
afterAll(async () => {
  await session.close();
  await stub.stop();
});

describe('Phones entry snippets', () => {
  it('finds the Phones entry in the overflow menu, and no hidden Phones tile', async () => {
    await reload();
    expect((await run('suntory.findPhonesEntry')).value).toEqual({ inBar: true, inMenu: true, shown: true });
    expect((await run('apps.findPhones')).value.shown).toBe(false);
    await expect(run('apps.openPhones')).rejects.toThrow('shows no Phones tile');
  }, 25_000);
});
