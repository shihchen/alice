import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { redactOutput } from '../src/redact.js';
import '../src/snippets/index.js';
import { findSnippet } from '../src/snippets/registry.js';
import { LiveRun } from '../src/runner.js';
import { Session } from '../src/session.js';
import { parseStepFile } from '../src/stepfile.js';

beforeAll(() => {
  process.env.ALICE_HOME = mkdtempSync(join(tmpdir(), 'alice-home-'));
});

const shell = async (args: Record<string, unknown>, vars: Record<string, unknown> = {}) =>
  (await findSnippet('shell.run')!.run({ session: undefined as never, vars }, args)) as { value: any; evidenceText: string };

describe('shell.run', () => {
  it('saves the exit code, the output and the parsed JSON', async () => {
    const out = await shell({ command: `echo '{"spec":{"schedule":"0 8 * * *"}}'; echo note >&2`, expect: { json: { 'spec.schedule': '0 8 * * *' } } });
    expect(out.value).toMatchObject({ exitCode: 0, stderr: 'note', json: { spec: { schedule: '0 8 * * *' } } });
    expect(out.evidenceText).toContain('exit code 0');
  });

  it('fails on another exit code, names the last error line and keeps the evidence', async () => {
    const e = await shell({ command: 'echo half; echo broken pipe >&2; exit 3' }).catch((x) => x);
    expect(e.message).toContain('exit code 3; the step expects 0. Its last error line: broken pipe');
    expect(e.evidenceText).toContain('half');
    expect((await shell({ command: 'exit 3', expect: { exitCode: [0, 3] } })).value.exitCode).toBe(3);
  });

  it('fails when an early part of a pipeline fails, and when stdout lacks the text', async () => {
    await expect(shell({ command: 'false | cat' })).rejects.toThrow('exit code 1');
    await expect(shell({ command: 'echo one', expect: { text: 'two' } })).rejects.toThrow('does not contain "two"');
    await expect(shell({ command: 'echo one', expect: { json: { a: 1 } } })).rejects.toThrow('json a');
  });

  it('refuses a misspelled check before the command runs', async () => {
    await expect(shell({ command: 'echo one', expect: { exit: 0 } })).rejects.toThrow('no check "exit"');
  });

  it('hands a value over as data, so the value never runs', async () => {
    const value = `$(echo ran); "'\`echo ran\``;
    expect((await shell({ command: 'printf %s "$VALUE"', env: { VALUE: value } })).value.stdout).toBe(value);
  });

  it('stops a command and its children at the timeout, and at too much output', async () => {
    const started = Date.now();
    await expect(shell({ command: 'sleep 20 | sleep 20', timeoutMs: 300 })).rejects.toThrow('did not finish in 0.3 s');
    await expect(shell({ command: 'yes' })).rejects.toThrow('more than 1 MB');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  // macOS ships no setsid command.
  it.skipIf(spawnSync('sh', ['-c', 'command -v setsid']).status !== 0)('stops waiting for a child that left the group', async () => {
    const started = Date.now();
    await expect(shell({ command: 'setsid sleep 8', timeoutMs: 300 })).rejects.toThrow('did not finish in 0.3 s');
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('refuses a variable that bash acts on, a missing folder and a json check of the wrong shape', async () => {
    await expect(shell({ command: 'true', env: { BASH_ENV: '$(echo ran >&2)' } })).rejects.toThrow('may not set BASH_ENV');
    await expect(shell({ command: 'true', cwd: '/no/such/folder' })).rejects.toThrow('does not exist');
    await expect(shell({ command: 'echo 1', expect: { json: 1 } })).rejects.toThrow('path: value');
    await expect(shell({ command: 'echo 4', expect: { text: 5 } })).rejects.toThrow('does not contain "5"');
  });

  it('quotes a failed JSON check with the secret hidden, and hides a secret variable printed bare', async () => {
    const e = await shell({ command: `h=hunter; printf '{"key":"sk_live_abcdefgh1234","secrets":{"db":"%s2"}}' $h`, expect: { json: { key: 'x', 'secrets.db': 'y' } } }).catch((x) => x);
    expect(e.message).toContain('json key');
    expect(e.message + e.evidenceText).not.toMatch(/abcdefgh1234|hunter2/);
    expect((await shell({ command: 'echo "$API_TOKEN"', env: { API_TOKEN: 'plainvalue' } })).value.stdout).toBe('[hidden]');
  });

  it('hides an expected secret in the sentence, and keeps JSON readable beside a numeric secret', async () => {
    const e = await shell({ command: 'echo one', env: { API_TOKEN: 'plainvalue' }, expect: { text: 'plainvalue' } }).catch((x) => x);
    expect(e.message).not.toContain('plainvalue');
    expect((await shell({ command: `echo '{"a":12345,"b":{"c":7}}'`, env: { PIN_TOKEN: '12345' } })).value.json).toEqual({ a: '[hidden]', b: { c: 7 } });
    const s = await shell({ command: `k=Secret; printf '{"kind":"%s","data":{"a":"b"}}' $k`, expect: { json: { 'data.a': 'x' } } }).catch((x) => x);
    expect(s.message).toContain('alice hides the value');
  });

  it('refuses the refused tenant, and a live tenant without "live: allowed"', async () => {
    await expect(shell({ command: 'echo "$T"', env: { T: 'hendersondentalus0' } })).rejects.toThrow('never runs a command that names hendersondental');
    await expect(shell({ command: 'echo waynedental' })).rejects.toThrow('live tenant');
    await expect(shell({ command: 'echo a' }, { target: { live: true } })).rejects.toThrow('live tenant');
    expect((await shell({ command: 'echo a', live: 'allowed' }, { target: { live: true } })).value.stdout).toBe('a');
  });

  it('keeps secrets out of the run folder and leaves a failure readable', async () => {
    const steps = `name: t
steps:
  - { do: a, by: script, snippet: shell.run, with: { command: 'echo "API_TOKEN=$V"; echo "practice shown" >&2; exit 2', env: { V: "{{secret}}" } } }
`;
    const ask = {} as never;
    const marker = join(mkdtempSync(join(tmpdir(), 'alice-')), 'ran');
    const live = new LiveRun(parseStepFile(steps, 'steps/t.yaml'), {
      runsRoot: mkdtempSync(join(tmpdir(), 'alice-')), headed: false, session: new Session({ headed: false, slowMoMs: 0 }), ask, print: () => undefined, vars: { secret: 'abcd1234wxyz' },
    });
    const entry = await live.runStep(1);
    expect(entry.error).toContain('practice shown');
    const changed = await live.runStep(1, { with: { command: `touch ${marker} {{secret}}` } });
    expect(changed.error).toContain('inside "command"');
    expect(existsSync(marker)).toBe(false);
    for (const name of ['run.jsonl', ...entry.evidence]) expect(readFileSync(join(live.dir, name), 'utf8')).not.toContain('abcd1234wxyz');
  });
});

describe('a typed password in a shell step', () => {
  it('stays out of the run folder under a harmless variable name', async () => {
    const steps = `name: t
steps:
  - { do: a, by: person, why: typed, ask: Password, save: word }
  - { do: b, by: script, snippet: shell.run, with: { command: 'echo "$V"', env: { V: "{{word}}" } }, save: out }
`;
    const live = new LiveRun(parseStepFile(steps, 'steps/t.yaml'), {
      runsRoot: mkdtempSync(join(tmpdir(), 'alice-')), headed: false, session: new Session({ headed: false, slowMoMs: 0 }), print: () => undefined,
      ask: { enter: async () => undefined, choice: async () => 'yes', text: async () => 'typedvalue99' },
    });
    await live.runStep(1);
    const entry = await live.runStep(2);
    expect(entry.outcome).toBe('pass');
    for (const name of ['run.jsonl', ...entry.evidence]) expect(readFileSync(join(live.dir, name), 'utf8')).not.toContain('typedvalue99');
  });
});

describe('a shell step in a step file', () => {
  it('refuses a {{name}} inside the command', () => {
    const text = (w: string) => `name: t\nsteps:\n  - { do: a, by: script, snippet: shell.run, with: ${w} }\n`;
    expect(() => parseStepFile(text('{ command: "echo {{x}}" }'), 'x.yaml')).toThrow('inside "command"');
    expect(parseStepFile(text('{ command: "echo $X", env: { X: "{{x}}" } }'), 'x.yaml').steps).toHaveLength(1);
  });
});

describe('redactOutput', () => {
  it('hides named values and keys, and keeps the rest', () => {
    const out = redactOutput('AWS_SECRET_ACCESS_KEY=abc/def+1\n  password: hunter2 x\nkey sk_live_abcdefgh1234\nsk_test_\nname: nightly\nrun --token="a b" now');
    for (const s of ['abc/def', 'hunter2', 'abcdefgh1234', 'a b']) expect(out).not.toContain(s);
    for (const s of ['sk_live_[hidden]', 'sk_test_', 'name: nightly', 'now']) expect(out).toContain(s);
    expect(redactOutput('{"token":"abc","a":1}')).toBe('{"token":"[hidden]","a":1}');
  });

  it('hides a secret in each shape that common tools print', () => {
    const shapes = [
      'data:\n  password: FAKE1234', 'password: |\n  FAKE1234\n  more', 'aws_secret_access_key = FAKE1234', 'set -gx AWS_SESSION_TOKEN FAKE1234',
      '> Authorization: Bearer FAKE1234xyz', 'postgres://me:FAKE1234@host/db', '- name: DB_PASSWORD\n  value: FAKE1234', '[{"Env":["DB_PASSWORD=FAKE1234"]}]',
      '{"a":1}\n{"token":"FAKE1234"}', '[{"name":"DB_PASSWORD","value":"FAKE1234"}]', 'kind: Secret\ndata:\n  tls.key: FAKE1234', '{"kind":"Secret","data":{"DB_CONN":"FAKE1234"}}',
      'INFO got {"token":"FAKE1234"}', '-----BEGIN RSA PRIVATE KEY-----\nFAKE1234\n-----END RSA PRIVATE KEY-----', 'password | FAKE1234', 'run --token FAKE1234',
      'password: |\n\n  FAKE1234', '- value: FAKE1234\n  name: DB_PASSWORD', 'ghp_FAKE1234FAKE1234', 'Authorization: Basic FAKE1234',
    ];
    for (const shape of shapes) expect(redactOutput(shape), shape).not.toContain('FAKE1234');
    const plain = 'NAME   READY\nsecret/aws-sweep-credentials created\nlast: 2027-01-01T08:00:00Z\nkind: CronJob\nexit code = 1\nsecretName: web\nautomountServiceAccountToken: false\nbasic authentication\n[1] started';
    expect(redactOutput(plain)).toBe(plain);
  });

  it('takes little time on a megabyte of any shape', () => {
    for (const word of ['A', 'a.b-', 'eyJ-', 'eyJ', 'sk_', 'a=', 'a="', "a='b ", ' ', '\n', '- ', '{', '[', '{"a":', '://a:', 'name: a\n', 'password: |\n\n', 'Bearer ', '--a ', '-----BEGIN PRIVATE KEY-----', 'kind ', 'set -x ', '[{\n', '{}}\n']) {
      const started = Date.now();
      redactOutput(word.repeat(Math.ceil(1_000_000 / word.length)));
      expect(Date.now() - started, JSON.stringify(word)).toBeLessThan(1500);
    }
  }, 60_000);
});

describe('alice stopped from outside', () => {
  it.each(['SIGINT', 'SIGTERM'] as const)('takes the running command with it on %s', async (signal) => {
    const dir = mkdtempSync(join(tmpdir(), 'alice-stop-'));
    mkdirSync(join(dir, 'steps'));
    writeFileSync(join(dir, 'steps', 'a.yaml'), 'name: a\nsteps:\n  - { do: a, by: script, snippet: shell.run, with: { command: "touch began; sleep 2; touch survived" } }\n');
    const child = spawn('node', [resolve('dist/cli.js'), 'run', 'steps/a.yaml'], { cwd: dir, stdio: 'ignore' });
    for (let i = 0; i < 100 && !existsSync(join(dir, 'began')); i++) await new Promise((r) => setTimeout(r, 50));
    expect(existsSync(join(dir, 'began'))).toBe(true);
    const ended = new Promise((r) => child.on('exit', r));
    child.kill(signal);
    await ended;
    await new Promise((r) => setTimeout(r, 2300));
    expect(existsSync(join(dir, 'survived'))).toBe(false);
  }, 15_000);
});
