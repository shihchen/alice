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
    expect((await run('apps.findPhones', { timeoutMs: 1_000 })).value.shown).toBe(false);
    await expect(run('apps.openPhones', { timeoutMs: 1_000 })).rejects.toThrow('shows no Phones tile');
    await (await session.page()).evaluate('window.phonesTile = true; over.innerHTML = ""');
    expect((await run('apps.openPhones')).value.url).toBe(`${stub.url}/portal`);
  }, 25_000);

  it('saves the address of the new tab when another tab navigates first', async () => {
    const page = await reload();
    await page.evaluate(`
      window.phonesTile = true;
      const other = window.open('/other');
      const open = window.open.bind(window);
      window.open = (...a) => { other.location = '/elsewhere'; setTimeout(() => open(...a), 500); };
    `);
    expect((await run('apps.openPhones')).value.url).toBe(`${stub.url}/portal`);
    expect(stub.seen.findIndex((r) => r.path === '/elsewhere')).toBeGreaterThan(-1);
  });
});
