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

describe('Suntory phone panel snippets', () => {
  it('closes the announcement, opens the panel once and reads an idle panel', async () => {
    await reload();
    expect((await run('suntory.closeAnnouncements')).value.closed).toBe(1);
    await expect(run('suntory.readPhonePanel')).rejects.toThrow('the phone panel is closed');
    expect((await run('suntory.openPhonePanel')).value.connection).toBe('Ready');
    await run('suntory.openPhonePanel');
    expect((await run('suntory.readPhonePanel')).value).toEqual({ connection: 'Ready', callState: '', callName: '', duration: '', muted: false, onHold: false, heldCalls: 0, lastEndReason: '' });
    expect((await run('suntory.pasteNumber', { number: '+1 (555) 010-0123' })).value.shown).toBe('15550100123');
    await run('suntory.closePhonePanel');
  });

  it('holds and resumes a call, and waits for the late button', async () => {
    const page = await reload();
    await run('suntory.openPhonePanel');
    await expect(run('suntory.hold')).rejects.toThrow('no call is up');
    await page.evaluate('inCall()');
    expect((await run('suntory.hold')).value.changed).toBe(true);
    expect((await run('suntory.hold')).value.changed).toBe(false);
    expect((await run('suntory.readPhonePanel')).value).toMatchObject({ callState: 'active', callName: '1002', duration: '0:07', muted: true, onHold: true });
    expect((await run('suntory.resume')).value.changed).toBe(true);
    await page.evaluate(`document.querySelector('[data-testid="cph-phone-call-hold"]').onclick = () => { call.innerHTML = ''; }`);
    await expect(run('suntory.hold')).rejects.toThrow('the call ended');
  }, 20_000);

  it('transfers with and without asking first', async () => {
    const page = await reload();
    await run('suntory.openPhonePanel');
    await page.evaluate('inCall()');
    await run('suntory.transferNow', { destination: 1003 });
    await run('suntory.askFirst', { destination: '1004' });
    await run('suntory.putThrough');
    await run('suntory.neverMind');
    expect(await page.evaluate('log')).toEqual(['now 1003', 'ask 1004', 'put', 'never']);
  });

  it('reads a failed call and the end reason', async () => {
    const page = await reload();
    await run('suntory.openPhonePanel');
    await expect(run('suntory.waitForCallError', { timeoutMs: 200 })).rejects.toThrow('reported no failed call');
    await page.evaluate(`ended('no-answer')`);
    expect((await run('suntory.waitForCallError')).value).toEqual({ message: 'The line is busy', failure: 'busy' });
    expect((await run('suntory.waitForEndReason', { reason: 'no-answer' })).value.reason).toBe('no-answer');
    await expect(run('suntory.waitForEndReason', { reason: 'rejected', timeoutMs: 200 })).rejects.toThrow('reads the end reason "no-answer"');
  });
});
