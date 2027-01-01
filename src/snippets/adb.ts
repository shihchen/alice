import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { redactOutput } from '../redact.js';
import { aliceHome } from '../settings.js';
import { snippet, text, type SnippetContext } from './registry.js';
import { ms, sleep, until } from './page.js';

const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;

// Adb.cs Find: Appium runs the SDK's own adb, and an adb of another version kills the server that Appium uses.
function adbPath(): string {
  const roots = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(homedir(), 'Android', 'Sdk'), join(homedir(), 'Library', 'Android', 'sdk')];
  return roots.filter((r): r is string => !!r).map((r) => join(r, 'platform-tools', 'adb')).find((p) => existsSync(p)) ?? 'adb';
}

export function deviceOf(ctx: SnippetContext, args: Record<string, unknown>): string {
  const phone = (ctx.vars.target as { phone1?: { id?: string } } | undefined)?.phone1;
  const id = args.device === undefined ? phone?.id : text(args, 'device');
  if (!id) throw new Error('the step names no phone: fill in phone1 in the target bar, or give "device" under "with"');
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id)) throw new Error('"device" must be a device id as adb lists it');
  return id;
}

function packageOf(args: Record<string, unknown>): string {
  const name = text(args, 'package');
  // adb joins its words into one line for the phone's shell, so only a plain package name may go in.
  if (!PACKAGE.test(name)) throw new Error('"package" must be an app id such as com.curvedental.mobile.qa');
  return name;
}

function adb(device: string, words: string[], timeoutMs = 30_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(adbPath(), ['-s', device, ...words], { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024, encoding: 'buffer' }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const what = `adb ${words.slice(0, 3).join(' ')}`;
      const e = err as Error & { code?: number | string; killed?: boolean };
      if (e.code === 'ENOENT') return reject(new Error('alice found no adb in ANDROID_HOME, the Android SDK folder or PATH'));
      if (e.killed) return reject(new Error(`${what} did not finish within ${timeoutMs / 1000} seconds`));
      const said = `${stderr.toString('utf8')}\n${stdout.toString('utf8')}`.trim().split('\n').slice(0, 3).join(' ');
      // adb's own messages name the phone, and a device id stays out of the run log.
      reject(Object.assign(new Error(`${what} failed with exit code ${e.code}: ${redactOutput(said).split(device).join('[phone]')}`), { output: `${stderr.toString('utf8')}\n${stdout.toString('utf8')}` }));
    });
  });
}

const shell = async (device: string, words: string[], timeoutMs?: number): Promise<string> => (await adb(device, ['shell', ...words], timeoutMs)).toString('utf8');

// Adb.cs RequireWhole: dumpsys cuts a slow service off with this line and still ends with exit code 0.
async function dumpsys(device: string, words: string[]): Promise<string> {
  const dump = await shell(device, ['dumpsys', ...words]);
  if (dump.includes('DUMP TIMEOUT')) throw new Error(`the phone cut "dumpsys ${words.join(' ')}" off, so the output proves nothing; run the step again`);
  return dump;
}

snippet('adb.install', 'Install an APK file over the app on an Android phone, keeping the app\'s data. with: apk (the file on this computer), device ({{target.phone1.id}}), timeoutMs (180000). unproven', async (ctx, args) => {
  const apk = text(args, 'apk').replace(/^~(?=\/)/, homedir());
  if (!existsSync(apk)) throw new Error('the APK file under "apk" does not exist on this computer');
  const out = (await adb(deviceOf(ctx, args), ['install', '-r', apk], ms(args, 180_000))).toString('utf8');
  if (!/^Success\s*$/m.test(out)) throw new Error(`adb install printed no Success: ${out.trim().split('\n').slice(-2).join(' ')}`);
});

snippet('adb.startApp', 'Start an app on an Android phone and check that the app is still running after some seconds. with: package, seconds (5), device ({{target.phone1.id}}). saves: pid. unproven', async (ctx, args) => {
  const device = deviceOf(ctx, args);
  const name = packageOf(args);
  // pidof ends with exit code 1 when no such process runs; any other fault is adb's own.
  const pidOf = () =>
    shell(device, ['pidof', name]).then((o) => o.trim(), (e: Error) => {
      if (/exit code 1: *$/.test(e.message)) return '';
      throw e;
    });
  // monkey starts the app's own launcher screen, so the step needs no activity name.
  const out = await shell(device, ['monkey', '-p', name, '-c', 'android.intent.category.LAUNCHER', '1']).catch((e: Error & { output?: string }) => {
    // monkey prints its arguments first, so the reason can sit below the lines that the message quotes.
    if (/No activities found|monkey aborted/i.test(e.output ?? '')) return e.output!;
    throw e;
  });
  if (/No activities found|monkey aborted/i.test(out)) throw new Error(`the phone could not start ${name}; is the app installed?`);
  const started = await until(pidOf, (p) => p !== '', 15_000, 500);
  if (!started.ok) throw new Error(`${name} did not start within 15 seconds`);
  await sleep(ms(args, 5, 'seconds') * 1000);
  const pid = await pidOf();
  if (pid !== started.last) throw new Error(pid === '' ? `${name} stopped within seconds of its start` : `${name} restarted within seconds of its start, which points at a crash`);
  return { value: { pid } };
});

snippet('adb.readBuild', 'Read which build of an app an Android phone holds. with: package, debuggable (true or false; the step fails on the other), device ({{target.phone1.id}}). saves: version, build, debuggable. unproven', async (ctx, args) => {
  const device = deviceOf(ctx, args);
  const name = packageOf(args);
  const dump = await dumpsys(device, ['package', name]);
  const version = /versionName=(\S+)/.exec(dump)?.[1]; // AndroidPlatform.cs ReadInstalledVersionAsync
  const build = /versionCode=(\d+)/.exec(dump)?.[1];
  const flags = [...dump.matchAll(/^\s*(?:pkgFlags|flags)=\[(.*)\]\s*$/gm)].map((m) => m[1]);
  if (!version || !build) throw new Error(`the phone names no version for ${name}; is the app installed?`);
  if (flags.length === 0) throw new Error(`the phone lists no flags for ${name}, so alice cannot tell a debug build from a release build`);
  const debuggable = flags.some((f) => /\bDEBUGGABLE\b/.test(f));
  const evidenceText = `${name} ${version} (${build})\n${flags.map((f) => `flags=[${f}]`).join('\n')}\n`;
  if (args.debuggable !== undefined && String(args.debuggable) !== String(debuggable)) throw Object.assign(new Error(`${name} on the phone is a ${debuggable ? 'debug' : 'release'} build; the step expects a ${debuggable ? 'release' : 'debug'} build`), { evidenceText });
  return { value: { version, build, debuggable }, evidenceText };
});

// TelecomAudioRoute.cs AudioState: Android 15 and later write the second form, older ones the first, both oldest first.
function routeIn(dump: string): string {
  const lines = dump.split('\n');
  const header = lines.findIndex((l) => l.trim() === 'mCalls:');
  if (header < 0) throw new Error('the phone lists no calls section, so alice cannot tell a live call from an ended one');
  const indent = (l: string | undefined) => (l ?? '').length - (l ?? '').trimStart().length;
  // TelecomCalls.cs ReadHeldAsync: live calls sit indented under the header; the rest keeps the routes of ended calls.
  if (!lines[header + 1]?.trim() || indent(lines[header + 1]) <= indent(lines[header])) return '';
  const all = [...lines.slice(header).join('\n').matchAll(/(?:isMuted: (?:true|false), route: |Entering audio route: AudioRoute\[Type=TYPE_)([A-Z_]+)/g)];
  return (all.at(-1)?.[1] ?? '').toLowerCase();
}

snippet('adb.audioRoute', 'Read where an Android phone plays the call: earpiece, speaker, bluetooth or wired. with: route (the step waits for this route and fails without it), device ({{target.phone1.id}}), timeoutMs (10000). saves: route. unproven', async (ctx, args) => {
  const device = deviceOf(ctx, args);
  const wanted = args.route === undefined ? undefined : text(args, 'route').toLowerCase();
  const timeout = ms(args, 10_000);
  const read = async () => routeIn(await dumpsys(device, ['telecom']));
  // Android names a headset's route BLUETOOTH, BLUETOOTH_SCO or BLUETOOTH_LE.
  const got = await until(read, (r) => (wanted === undefined ? r !== '' : r === wanted || r.startsWith(`${wanted}_`)), timeout, 1_000);
  if (!got.ok) throw new Error(got.last === '' ? 'the phone reports no audio route, so no call is up' : `the phone plays the call through "${got.last}" after ${timeout / 1000} seconds; the step expects "${wanted}"`);
  return { value: { route: got.last } };
});

snippet('adb.waitForLog', 'Wait until an Android phone\'s log holds a line with a text. with: text, sinceSeconds (60, how far back the search starts), device ({{target.phone1.id}}), timeoutMs (30000). saves: line (with its secrets hidden), matches. unproven', async (ctx, args) => {
  const device = deviceOf(ctx, args);
  const wanted = text(args, 'text');
  const timeout = ms(args, 30_000);
  // The phone's own clock, because the phone and this computer can disagree by minutes.
  const now = Number((await shell(device, ['date', '+%s'])).trim());
  if (!Number.isFinite(now)) throw new Error('the phone did not tell the time');
  const since = `${now - ms(args, 60, 'sinceSeconds')}.000`;
  const read = async () => (await shell(device, ['logcat', '-d', '-v', 'epoch', '-T', since])).split('\n').filter((l) => l.includes(wanted));
  const got = await until(read, (lines) => lines.length > 0, timeout, 1_000);
  if (!got.ok) throw new Error(`the phone's log held no line with the text within ${timeout / 1000} seconds`);
  const secrets = ctx.secrets?.().filter((s) => s !== '') ?? [];
  const lines = got.last.map((l) => redactOutput(l.trim(), (t) => secrets.reduce((left, s) => left.split(s).join('[hidden]'), t)));
  return { value: { line: lines.at(-1), matches: lines.length }, evidenceText: `${lines.slice(-50).join('\n')}\n` };
});

snippet('adb.screenshot', 'Save a screenshot of an Android phone as a PNG file on this computer. with: folder (~/.alice/phone-screenshots), device ({{target.phone1.id}}). saves: path. unproven', async (ctx, args) => {
  const out = await adb(deviceOf(ctx, args), ['exec-out', 'screencap', '-p']);
  // A phone with two displays prints a warning ahead of the image.
  const start = out.indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const png = out.subarray(Math.max(start, 0));
  if (start < 0) throw new Error('the phone sent no PNG image');
  const folder = args.folder === undefined ? join(aliceHome(), 'phone-screenshots') : text(args, 'folder').replace(/^~(?=\/)/, homedir());
  mkdirSync(folder, { recursive: true });
  const path = join(folder, `phone-${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
  writeFileSync(path, png);
  return { value: { path }, evidenceText: `${path}\n` };
});
