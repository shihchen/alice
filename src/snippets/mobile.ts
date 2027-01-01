import type { Session } from '../session.js';
import { redactOutput } from '../redact.js';
import { deviceOf } from './adb.js';
import { snippet, text, type SnippetContext } from './registry.js';
import { ms, until, word } from './page.js';

// flossie/ports.py, the ANDROID and IOS rows for local runs.
const PORTS = { android: { appium: 4723 }, ios: { appium: 4743, wda: 8102, mjpeg: 9102 } } as const;

type Platform = keyof typeof PORTS;

interface Open {
  server: string;
  id: string;
  device: string;
  platform: Platform;
}

// A failed step stops the run before mobile.closeSession, and a session left open later stops the next one's Appium helper on the phone.
function closeWith(session: Session, mine: Map<string, Open>): void {
  const close = session.close.bind(session);
  session.close = async () => {
    await Promise.all([...mine.values()].map((o) => call(o.server, 'DELETE', `/session/${o.id}`, undefined, 10_000).catch(() => undefined)));
    mine.clear();
    await close();
  };
}

const sessions = new WeakMap<Session, Map<string, Open>>();
const phoneName = (args: Record<string, unknown>): string => (typeof args.phone === 'string' && args.phone !== '' ? args.phone : 'phone1');

function kindOf(ctx: SnippetContext, args: Record<string, unknown>): string {
  return args.kind === undefined ? ((ctx.vars.target as Record<string, { kind?: string }> | undefined)?.[phoneName(args)]?.kind ?? '') : text(args, 'kind');
}

async function call(server: string, method: string, path: string, body?: unknown, timeoutMs = 60_000): Promise<any> {
  const res = await fetch(`${server}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) }).catch((e: Error & { cause?: { code?: string } }) => {
    throw new Error(e.name === 'TimeoutError' ? `Appium did not answer within ${timeoutMs / 1000} seconds` : `no Appium answers at ${server} (${e.cause?.code ?? e.message})`);
  });
  const value = ((await res.json().catch(() => ({}))) as { value?: any }).value;
  if (!res.ok) throw Object.assign(new Error(`Appium refused the action: ${String(value?.message ?? `status ${res.status}`).split('\n')[0]}`), { code: value?.error });
  return value;
}

function openOf(ctx: SnippetContext, args: Record<string, unknown>): Open {
  const open = sessions.get(ctx.session)?.get(phoneName(args));
  if (!open) throw new Error(`no Appium session is open for ${phoneName(args)}; run mobile.openSession first`);
  return open;
}

// Appium's own messages can name the phone, and a device id stays out of the run log.
const nameless = (device: string) => (e: Error) => {
  e.message = e.message.split(device).join('[phone]');
  throw e;
};

const act = (o: Open, method: string, path: string, body?: unknown) => call(o.server, method, `/session/${o.id}${path}`, body).catch(nameless(o.device));
const quoted = (s: string) => JSON.stringify(s);

// AndroidPlatform.cs and IosPlatform.cs ByTestId: a React Native test id is a resource id on Android and the accessibility id on iOS.
function locatorOf(o: Open, args: Record<string, unknown>, keys: string[]): { using: string; value: string; label: string } {
  const named = keys.filter((k) => args[k] !== undefined);
  if (named.length !== 1) throw new Error(`the step needs one of ${keys.map((k) => `"${k}"`).join(', ')} under "with"`);
  const key = named[0];
  const value = word(args, key);
  const label = `${key === 'id' ? 'accessibility id' : key === 'testId' ? 'test id' : 'text'} "${value}"`;
  if (key === 'id' || (key === 'testId' && o.platform === 'ios')) return { using: 'accessibility id', value, label };
  if (key === 'testId') return { using: '-android uiautomator', value: `new UiSelector().resourceId(${quoted(value)})`, label };
  if (o.platform === 'android') return { using: '-android uiautomator', value: `new UiSelector().textContains(${quoted(value)})`, label };
  return { using: '-ios predicate string', value: `visible == 1 AND (label CONTAINS ${quoted(value)} OR value CONTAINS ${quoted(value)})`, label };
}

async function find(o: Open, args: Record<string, unknown>, timeoutMs: number, keys = ['id', 'testId']): Promise<string> {
  const { using, value, label } = locatorOf(o, args, keys);
  const got = await until(
    () => act(o, 'POST', '/elements', { using, value }) as Promise<Array<Record<string, string>>>,
    (all) => all.length > 0,
    timeoutMs,
    500,
  );
  if (!got.ok) throw new Error(`the phone's screen shows nothing with the ${label} within ${timeoutMs / 1000} seconds`);
  return Object.values(got.last[0])[0];
}

snippet(
  'mobile.openSession',
  'Connect to a phone through an Appium server that is already running, and open the app with its data kept. with: app (the app id), phone (phone1), device ({{target.phone1.id}}), kind ({{target.phone1.kind}}), server (http://127.0.0.1), port (4723 for Android, 4743 for an iOS Simulator; required for an iPhone that is no Simulator), wdaPort, mjpegPort (8102 and 9102 for an iOS Simulator), capabilities (more Appium settings). saves: platform, port. unproven',
  async (ctx, args) => {
    const name = phoneName(args);
    const kind = kindOf(ctx, args);
    const platform: Platform | undefined = /android/i.test(kind) ? 'android' : /ios|iphone/i.test(kind) ? 'ios' : undefined;
    if (!platform) throw new Error(`"kind" must name Android or iPhone; it reads "${kind || 'nothing'}"`);
    const realIphone = platform === 'ios' && !/simulator/i.test(kind);
    // The Simulator's ports belong to the Simulator's Appium, which a real iPhone would take over.
    if (realIphone && args.port === undefined) throw new Error('a real iPhone needs its own "port" under "with"');
    const phone = (ctx.vars.target as Record<string, { id?: string }> | undefined)?.[name];
    if (args.device === undefined && !phone?.id) throw new Error(`the target bar names no ${name}; fill it in, or give "device" under "with"`);
    const device = deviceOf(ctx, { device: args.device ?? phone?.id });
    const port = ms(args, PORTS[platform].appium, 'port');
    const server = `${(args.server === undefined ? 'http://127.0.0.1' : text(args, 'server')).replace(/\/$/, '')}:${port}`;
    const app = text(args, 'app');
    const caps: Record<string, unknown> =
      platform === 'android'
        ? { platformName: 'Android', 'appium:automationName': 'UiAutomator2', 'appium:udid': device, 'appium:appPackage': app, 'appium:autoLaunch': false, 'appium:autoGrantPermissions': true, 'appium:disableWindowAnimation': true }
        : { platformName: 'iOS', 'appium:automationName': 'XCUITest', 'appium:udid': device, 'appium:bundleId': app, 'appium:autoAcceptAlerts': true };
    if (platform === 'ios') {
      const wda = args.wdaPort ?? (realIphone ? undefined : PORTS.ios.wda);
      const mjpeg = args.mjpegPort ?? (realIphone ? undefined : PORTS.ios.mjpeg);
      if (wda !== undefined) caps['appium:wdaLocalPort'] = Number(wda);
      if (mjpeg !== undefined) caps['appium:mjpegServerPort'] = Number(mjpeg);
    }
    // noReset keeps the tester's sign-in, and the long timeout leaves room for a person's step between two taps.
    Object.assign(caps, { 'appium:noReset': true, 'appium:newCommandTimeout': 1800 });
    for (const [k, v] of Object.entries((args.capabilities as Record<string, unknown>) ?? {})) caps[k.includes(':') || k === 'platformName' ? k : `appium:${k}`] = v;
    const mine = sessions.get(ctx.session) ?? new Map<string, Open>();
    const old = mine.get(name);
    if (old) await act(old, 'DELETE', '').catch(() => undefined);
    mine.delete(name);
    const made = await call(server, 'POST', '/session', { capabilities: { alwaysMatch: caps, firstMatch: [{}] } }, 240_000).catch(nameless(device));
    if (typeof made?.sessionId !== 'string') throw new Error('Appium opened no session and gave no reason');
    const open: Open = { server, id: made.sessionId, device, platform };
    if (!sessions.has(ctx.session)) closeWith(ctx.session, mine);
    sessions.set(ctx.session, mine.set(name, open));
    // AndroidPlatform.cs Options: a running call timer never lets the screen go idle, and each action would wait ten seconds for it.
    if (platform === 'android') {
      await act(open, 'POST', '/appium/settings', { settings: { waitForIdleTimeout: 300 } });
      // With noReset the driver leaves an app that already runs in the background there.
      await act(open, 'POST', '/execute/sync', { script: 'mobile: activateApp', args: [{ appId: app }] });
    }
    return { value: { platform, port } };
  },
);

snippet('mobile.tap', 'Tap one element on the phone. with: id (accessibility id), testId or text, phone (phone1), timeoutMs (15000). unproven', async (ctx, args) => {
  const o = openOf(ctx, args);
  await act(o, 'POST', `/element/${await find(o, args, ms(args, 15_000), ['id', 'testId', 'text'])}/click`, {});
});

snippet('mobile.type', 'Type into one field on the phone. with: id (accessibility id) or testId, value, clear (true), phone (phone1), timeoutMs (15000). unproven', async (ctx, args) => {
  const o = openOf(ctx, args);
  const value = word(args, 'value');
  const element = await find(o, args, ms(args, 15_000));
  if (args.clear === undefined || String(args.clear) === 'true') await act(o, 'POST', `/element/${element}/clear`, {});
  await act(o, 'POST', `/element/${element}/value`, { text: value });
});

snippet('mobile.readText', 'Read the text of one element on the phone. with: id (accessibility id) or testId, phone (phone1), timeoutMs (15000). saves: the text. unproven', async (ctx, args) => {
  const o = openOf(ctx, args);
  const shown = String((await act(o, 'GET', `/element/${await find(o, args, ms(args, 15_000))}/text`)) ?? '');
  const secrets = ctx.secrets?.().filter((s) => s !== '') ?? [];
  return { value: redactOutput(shown, (t) => secrets.reduce((left, s) => left.split(s).join('[hidden]'), t)) };
});

snippet('mobile.waitForText', 'Wait until the phone\'s screen shows a text. with: text, phone (phone1), timeoutMs (30000). unproven', async (ctx, args) => {
  const o = openOf(ctx, args);
  await find(o, { text: text(args, 'text') }, ms(args, 30_000), ['text']);
});

snippet('mobile.closeSession', 'End the Appium session of a phone, at the end of a step file. with: phone (phone1). saves: closed. unproven', async (ctx, args) => {
  const open = sessions.get(ctx.session)?.get(phoneName(args));
  if (!open) return { value: { closed: false } };
  sessions.get(ctx.session)!.delete(phoneName(args));
  await act(open, 'DELETE', '');
  return { value: { closed: true } };
});
