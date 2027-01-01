import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newSession, runner, Stub } from './stub.js';

const KEY = 'element-6066-11e4-a52e-4f735466cecf';
let stub: Stub;
let misses = 0;
const android = { target: { phone1: { id: 'stub-phone', kind: 'Android emulator' } } };
const ios = { target: { phone1: { id: 'stub-sim', kind: 'iOS Simulator' } } };

beforeAll(async () => {
  stub = await Stub.start((r) => {
    if (r.method === 'POST' && r.path === '/session') return { json: { value: { sessionId: 's1', capabilities: {} } } };
    if (r.path.endsWith('/elements')) return { json: { value: r.body.value.includes('missing') || misses-- > 0 ? [] : [{ [KEY]: 'e1' }] } };
    if (r.path.endsWith('/text')) return { json: { value: 'On the call' } };
    if (r.path.endsWith('/click') && r.path.includes('e1') && stub.seen.some((s) => s.body?.value === 'stale')) return { status: 404, json: { value: { error: 'stale element reference', message: 'the element left the screen\nstack' } } };
    return { json: { value: null } };
  });
});
beforeEach(() => {
  stub.seen.length = 0;
  misses = 0;
});
afterAll(() => stub.stop());

const open = (extra = {}) => ({ app: 'com.curvedental.mobile.qa', port: new URL(stub.url).port, ...extra });

describe('mobile snippets', () => {
  it('opens an Android session that keeps the app\'s data', async () => {
    const run = runner(newSession(), android);
    await expect(run('mobile.tap', { id: 'Call' })).rejects.toThrow('run mobile.openSession first');
    await run('mobile.openSession', open({ capabilities: { systemPort: 8205 } }));
    expect(stub.seen[0].body.capabilities.alwaysMatch).toMatchObject({ platformName: 'Android', 'appium:udid': 'stub-phone', 'appium:noReset': true, 'appium:systemPort': 8205 });
    await run('mobile.tap', { testId: 'dial-call' });
    expect(stub.seen.at(-2)!.body).toEqual({ using: '-android uiautomator', value: 'new UiSelector().resourceId("dial-call")' });
    expect(stub.seen.at(-1)!.path).toBe('/session/s1/element/e1/click');
    expect(stub.seen.find((s) => s.path.endsWith('/settings'))!.body.settings.waitForIdleTimeout).toBe(300);
    expect(stub.seen.find((s) => s.path.endsWith('/execute/sync'))!.body).toEqual({ script: 'mobile: activateApp', args: [{ appId: 'com.curvedental.mobile.qa' }] });
    await expect(run('mobile.openSession', open({ phone: 'phone2', kind: 'Android emulator' }))).rejects.toThrow('names no phone2');
    expect((await run('mobile.closeSession')).value.closed).toBe(true);
    expect(stub.seen.at(-1)).toMatchObject({ method: 'DELETE', path: '/session/s1' });
    expect((await run('mobile.closeSession')).value.closed).toBe(false);
  });

  it('ends an open Appium session when alice closes the run', async () => {
    const session = newSession();
    await runner(session, ios)('mobile.openSession', open());
    await session.close();
    expect(stub.seen.at(-1)).toMatchObject({ method: 'DELETE', path: '/session/s1' });
  });

  it('opens an iOS Simulator session on the Simulator\'s ports', async () => {
    const run = runner(newSession(), ios);
    await run('mobile.openSession', open());
    expect(stub.seen[0].body.capabilities.alwaysMatch).toMatchObject({ 'appium:wdaLocalPort': 8102, 'appium:mjpegServerPort': 9102, 'appium:bundleId': 'com.curvedental.mobile.qa' });
    await run('mobile.type', { testId: 'number', value: 1002 });
    expect(stub.seen.slice(-3).map((s) => [s.path.split('/').at(-1), s.body])).toEqual([['elements', { using: 'accessibility id', value: 'number' }], ['clear', {}], ['value', { text: '1002' }]]);
    expect((await run('mobile.readText', { id: 'state' })).value).toBe('On the call');
  });

  it('waits for a text, and names what never showed', async () => {
    const run = runner(newSession(), ios);
    await run('mobile.openSession', open());
    misses = 2;
    await run('mobile.waitForText', { text: 'On the call' });
    expect(stub.seen.filter((s) => s.path.endsWith('/elements'))).toHaveLength(3);
    await expect(run('mobile.waitForText', { text: 'missing', timeoutMs: 100 })).rejects.toThrow('nothing with the text "missing"');
    await expect(run('mobile.tap', {})).rejects.toThrow('needs one of');
  });

  it('asks for the ports of a real iPhone, and for a known kind', async () => {
    const run = runner(newSession(), { target: { phone1: { id: 'stub-iphone', kind: 'real iPhone' } } });
    await expect(run('mobile.openSession', { app: 'a.b' })).rejects.toThrow('needs its own "port"');
    await expect(run('mobile.openSession', { app: 'a.b', kind: 'iPhone' })).rejects.toThrow('needs its own "port"');
    await expect(run('mobile.openSession', { app: 'a.b', kind: 'other' })).rejects.toThrow('must name Android or iPhone');
  });

  it('reports a refusal in one line, and a server that is not running', async () => {
    const run = runner(newSession(), ios);
    await run('mobile.openSession', open());
    await expect(run('mobile.tap', { id: 'stale' })).rejects.toThrow(/^Appium refused the action: the element left the screen$/);
    await expect(run('mobile.openSession', { app: 'a.b', port: 9 })).rejects.toThrow('no Appium answers');
  });
});
