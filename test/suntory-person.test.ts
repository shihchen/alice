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

describe('Suntory call pop, person and seat snippets', () => {
  it('reads the call pop after its match settles, declines and dismisses', async () => {
    const page = await reload();
    await page.evaluate(`pop('unknown'); setTimeout(() => pop('one'), 600)`);
    expect((await run('suntory.waitForCallPop', { match: 'one' })).value).toMatchObject({ number: '(555) 010-0123', match: 'one', cards: 1 });
    await expect(run('suntory.waitForNoCallPop', { timeoutMs: 200 })).rejects.toThrow('still on the page');
    await run('suntory.decline');
    expect(await page.title()).toBe('declined');
    await run('suntory.waitForNoCallPop');
    await page.evaluate(`pop('one')`);
    await run('suntory.dismissCallPop');
    expect(await page.title()).toBe('dismissed');
  });

  it('opens a person, calls an enabled number and refuses a disabled one', async () => {
    const page = await reload();
    await run('suntory.openContact', { search: 'Maria', personId: 42 });
    expect(await page.locator('#pid').innerText()).toBe('42');
    await run('suntory.clickToCall', { field: 'cell-phone' });
    expect(await page.title()).toBe('dialled cell');
    await expect(run('suntory.clickToCall', { field: 'home-phone' })).rejects.toThrow('was disabled');
  }, 20_000);

  it('sends the verification email, and reports a failed one', async () => {
    const page = await reload();
    await page.evaluate('picker(true)');
    await run('suntory.sendSeatVerification');
    await page.evaluate('picker(false)');
    await expect(run('suntory.sendSeatVerification')).rejects.toThrow('Try later');
  });
});
