import { chmodSync, rmSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import '../src/snippets/index.js';
import { findSnippet } from '../src/snippets/registry.js';

const root = mkdtempSync(join(tmpdir(), 'alice-adb-'));
const old = { ...process.env };
const APP = 'com.curvedental.mobile.qa';

// The stub answers each adb command from a file named after the command's words, and logs every call.
const STUB = `#!/bin/bash
echo "$*" >> "${root}/calls"
shift 2
key=$(echo "$*" | tr -c 'A-Za-z0-9\\n' '_' | cut -c1-60)
for f in "${root}"/answers/*; do
  case "$key" in "$(basename "$f")"*) cat "$f"; [ -f "${root}/exit/$(basename "$f")" ] && exit $(cat "${root}/exit/$(basename "$f")"); exit 0;; esac
done
echo "error: no stub answer for $key" >&2; exit 9
`;

const answer = (words: string, out: string | Buffer, exit?: number) => {
  const key = words.replace(/[^A-Za-z0-9]/g, '_').slice(0, 60);
  writeFileSync(join(root, 'answers', key), out);
  if (exit !== undefined) writeFileSync(join(root, 'exit', key), String(exit));
};
const calls = () => readFileSync(join(root, 'calls'), 'utf8').trim().split('\n');
const run = async (name: string, args: Record<string, unknown> = {}, vars: Record<string, unknown> = { target: { phone1: { id: 'stub-phone', kind: 'real Android' } } }) =>
  ((await findSnippet(name)!.run({ session: undefined as never, vars }, args)) ?? {}) as { value?: any; evidenceText?: string };

beforeAll(() => {
  mkdirSync(join(root, 'platform-tools'));
  writeFileSync(join(root, 'platform-tools', 'adb'), STUB);
  chmodSync(join(root, 'platform-tools', 'adb'), 0o755);
  // Named as the SDK, so no test can reach a real adb and a real phone.
  process.env.ANDROID_HOME = root;
  process.env.ALICE_HOME = join(root, 'home');
});
beforeEach(() => {
  for (const d of ['answers', 'exit']) {
    rmSync(join(root, d), { recursive: true, force: true });
    mkdirSync(join(root, d), { recursive: true });
  }
  writeFileSync(join(root, 'calls'), '');
});
afterAll(() => {
  process.env = old;
});

describe('adb snippets', () => {
  it('installs on the phone of the run, and reports a refused install', async () => {
    const apk = join(root, 'app.apk');
    writeFileSync(apk, 'x');
    answer('install -r', 'Performing Streamed Install\nSuccess\n');
    await run('adb.install', { apk });
    expect(calls()).toEqual([`-s stub-phone install -r ${apk}`]);
    answer('install -r', 'Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE]\n', 1);
    await expect(run('adb.install', { apk })).rejects.toThrow('INSTALL_FAILED_UPDATE_INCOMPATIBLE');
    answer('install -r', 'Performing Streamed Install\n', 0);
    await expect(run('adb.install', { apk })).rejects.toThrow('printed no Success');
    await expect(run('adb.install', { apk: '/nowhere.apk' })).rejects.toThrow('does not exist');
    await expect(run('adb.install', { apk }, {})).rejects.toThrow('names no phone');
  });

  it('starts an app, and reports a missing one', async () => {
    answer('shell monkey', 'Events injected: 1\n');
    answer('shell pidof', '4242\n');
    expect((await run('adb.startApp', { package: APP, seconds: 0 })).value.pid).toBe('4242');
    answer('shell monkey', 'args: [-p, x]\n arg: "-p"\n arg: "x"\n arg: "-c"\n** No activities found to run, monkey aborted.\n', 252);
    await expect(run('adb.startApp', { package: APP, seconds: 0 })).rejects.toThrow('is the app installed');
    answer('shell monkey', "error: device 'stub-phone' not found\n", 1);
    const e = await run('adb.startApp', { package: APP, seconds: 0 }).catch((x) => x);
    expect(e.message).toContain("device '[phone]' not found");
    answer('shell monkey', 'Events injected: 1\n', 0);
    const crash = run('adb.startApp', { package: APP, seconds: 1 });
    setTimeout(() => answer('shell pidof', '4243\n'), 700);
    await expect(crash).rejects.toThrow('restarted within seconds');
    const stop = run('adb.startApp', { package: APP, seconds: 1 });
    setTimeout(() => answer('shell pidof', '', 1), 700);
    await expect(stop).rejects.toThrow('stopped within seconds');
    await expect(run('adb.startApp', { package: 'a.b; reboot' })).rejects.toThrow('must be an app id');
  });

  it('tells a release build from a debug build, and never guesses', async () => {
    answer('shell dumpsys package', '    versionCode=77 minSdk=29\n    versionName=0.1.0\n    flags=[ HAS_CODE ALLOW_CLEAR_USER_DATA ]\n');
    expect((await run('adb.readBuild', { package: APP, debuggable: false })).value).toEqual({ version: '0.1.0', build: '77', debuggable: false });
    answer('shell dumpsys package', '    versionCode=77 minSdk=29\n    versionName=0.1.0\n    flags=[ DEBUGGABLE HAS_CODE ]\n');
    await expect(run('adb.readBuild', { package: APP, debuggable: false })).rejects.toThrow('is a debug build');
    answer('shell dumpsys package', '    versionCode=77\n    versionName=0.1.0\n');
    await expect(run('adb.readBuild', { package: APP })).rejects.toThrow('lists no flags');
    answer('shell dumpsys package', 'DUMP TIMEOUT (10000ms) EXPIRED\n');
    await expect(run('adb.readBuild', { package: APP })).rejects.toThrow('proves nothing');
  });

  it('reads the newest audio route in both Android forms', async () => {
    answer('shell dumpsys telecom', 'old: isMuted: false, route: BLUETOOTH\nmCalls:\n x isMuted: false, route: EARPIECE, \n y isMuted: false, route: SPEAKER, \n');
    expect((await run('adb.audioRoute')).value.route).toBe('speaker');
    answer('shell dumpsys telecom', 'mCalls:\n Entering audio route: AudioRoute[Type=TYPE_SPEAKER, x]\n Entering audio route: AudioRoute[Type=TYPE_BLUETOOTH_SCO, x]\n');
    expect((await run('adb.audioRoute', { route: 'bluetooth' })).value.route).toBe('bluetooth_sco');
    await expect(run('adb.audioRoute', { route: 'earpiece', timeoutMs: 100 })).rejects.toThrow('expects "earpiece"');
    answer('shell dumpsys telecom', '  mCalls:\n  mCallAudioManager:\n    Historical Events:\n      Entering audio route: AudioRoute[Type=TYPE_SPEAKER, x]\n');
    await expect(run('adb.audioRoute', { timeoutMs: 100 })).rejects.toThrow('no call is up');
  });

  it('finds a log line from the phone\'s clock, with secrets hidden', async () => {
    answer('shell date', '1800000000\n');
    answer('shell logcat', '1799999990.1 I App: call ended access_token=abcdef0123456789abcdef\n1799999991.1 I App: other\n');
    const out = await run('adb.waitForLog', { text: 'call ended' });
    expect(out.value.matches).toBe(1);
    expect(JSON.stringify(out)).not.toContain('abcdef0123456789');
    expect(calls()[1]).toContain('-T 1799999940.000');
    await expect(run('adb.waitForLog', { text: 'never', timeoutMs: 100 })).rejects.toThrow('held no line');
  });

  it('saves a screenshot, and refuses an answer that is no image', async () => {
    answer('exec-out screencap', Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 255]));
    const { path } = (await run('adb.screenshot')).value;
    expect(path.startsWith(join(root, 'home', 'phone-screenshots'))).toBe(true);
    expect(readFileSync(path)).toHaveLength(10);
    answer('exec-out screencap', 'error');
    await expect(run('adb.screenshot')).rejects.toThrow('no PNG');
  });
});
