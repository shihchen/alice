import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { isSecretName, redactOutput } from '../redact.js';
import { loadSettings } from '../settings.js';
import { failedChecks } from './call.js';
import { snippet, text, type SnippetContext } from './registry.js';

const MAX_OUTPUT = 1_000_000;
// bash or the loader acts on these names before the command starts, and runs what some of them hold.
const REFUSED_ENV = /^(BASH.*|ENV|IFS|PATH|PS4|SHELLOPTS|PROMPT_COMMAND|LD_.*|DYLD_.*|NODE_OPTIONS)$/;
const CHECKS = new Set(['exitCode', 'text', 'json']);

interface Ran {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  stopped?: string;
}

function envOf(args: Record<string, unknown>): Record<string, string> {
  const raw = args.env ?? {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('"env" must be NAME: value lines');
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error(`the env name "${k}" must use letters, digits and underscores`);
    if (REFUSED_ENV.test(k)) throw new Error(`"env" may not set ${k}, because bash or the loader acts on that name; pick another name`);
    env[k] = v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v ?? '');
  }
  return env;
}

// alice cannot tell a command that reads from one that writes, so a live tenant needs the step's own "live: allowed".
function guardCommand(ctx: SnippetContext, args: Record<string, unknown>, words: string): void {
  const settings = loadSettings();
  const all = words.toLowerCase();
  for (const refused of settings.refusedTenants) if (all.includes(refused)) throw new Error(`alice never runs a command that names ${refused}`);
  const live = (ctx.vars.target as { live?: boolean } | undefined)?.live === true || settings.liveTenants.some((t) => all.includes(t));
  if (live && args.live !== 'allowed') throw new Error('alice runs no command against a live tenant unless the step says "live: allowed" under "with"');
}

function runCommand(command: string, env: Record<string, string>, cwd: string | undefined, timeoutMs: number): Promise<Ran> {
  return new Promise((resolve, reject) => {
    // Its own process group lets a timeout stop the whole pipeline, and leaves sudo no terminal to wait on for a password.
    const child = spawn('bash', ['-o', 'pipefail', '-c', command], { cwd, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
    let size = 0;
    let stopped: string | undefined;
    let settled = false;

    const kill = (): void => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // The group ended by itself a moment earlier.
      }
    };
    // The command sits in its own group, so Ctrl-C reaches alice alone and alice passes the stop on.
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
    const onSignal = (signal: NodeJS.Signals): void => {
      kill();
      for (const s of signals) process.off(s, onSignal);
      if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
    };
    for (const s of signals) process.on(s, onSignal);

    const settle = (act: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const s of signals) process.off(s, onSignal);
      child.stdout.destroy();
      child.stderr.destroy();
      act();
    };
    const finish = (exitCode: number | null, signal: string | null): void => {
      const textOf = (name: 'stdout' | 'stderr') => Buffer.concat(out[name]).toString('utf8').trimEnd();
      settle(() => resolve({ exitCode, signal, stdout: textOf('stdout'), stderr: textOf('stderr'), stopped }));
    };
    const stop = (why: string): void => {
      if (stopped !== undefined) return;
      stopped = why;
      kill();
      // A child that left the group with setsid can hold the output open for hours, so the step stops waiting for it.
      setTimeout(() => finish(null, 'SIGKILL'), 300);
    };
    const timer = setTimeout(() => stop(`the command did not finish in ${timeoutMs / 1000} s, and alice stopped it`), timeoutMs);

    for (const name of ['stdout', 'stderr'] as const) {
      child[name].on('data', (chunk: Buffer) => {
        if (stopped !== undefined) return;
        out[name].push(chunk);
        size += chunk.length;
        if (size > MAX_OUTPUT) stop('the command printed more than 1 MB, and alice stopped it; narrow the output with grep or tail');
      });
    }
    child.on('error', (e) => settle(() => reject(new Error(`the command did not start: ${e.message}`))));
    child.on('close', finish);
  });
}

// The values of secret-named variables are known, so they are hidden wherever the command prints them.
function hider(env: Record<string, string>, typed: string[]): (out: string) => string {
  const secrets = Object.entries({ ...process.env, ...env })
    .filter(([k, v]) => isSecretName(k) || /_(key|pass|pwd)$/i.test(k) ? (v ?? '').length >= (k in env ? 4 : 8) : false)
    .map(([, v]) => v as string)
    .concat(typed.filter((v) => v.length >= 4))
    .sort((a, b) => b.length - a.length);
  const mask = (text: string) => secrets.reduce((left, secret) => left.split(secret).join('[hidden]'), text);
  return (out) => redactOutput(out, mask);
}

// Each check reads the true output; the sentence about a failed check quotes the output with its secrets hidden.
function failedOutput(stdout: string, hidden: string, expect: Record<string, unknown>): string[] {
  const reply = (text: string) => ({ method: '', url: '', status: 0, headers: {}, text, json: jsonOf(text) });
  const checks: Array<Record<string, unknown>> = Object.entries((expect.json as Record<string, unknown>) ?? {}).map(([path, wanted]) => ({ json: { [path]: wanted } }));
  if (expect.text !== undefined) checks.push({ text: String(expect.text) });
  return checks.flatMap((c) => {
    const [raw] = failedChecks(reply(stdout), c);
    if (raw === undefined) return [];
    const [quoted] = failedChecks(reply(hidden), c);
    // The hidden copy can lack a value that the true output holds, and a sentence about that copy would mislead.
    if (quoted !== undefined && quoted.includes('holds no value') === raw.includes('holds no value')) return [quoted];
    return [`${c.json ? `json ${Object.keys(c.json)[0]}` : 'text'}: the output does not match the check, and alice hides the value`];
  });
}

function jsonOf(out: string): unknown {
  try {
    return JSON.parse(out);
  } catch {
    return undefined;
  }
}

snippet(
  'shell.run',
  'Run one command in bash on the machine that runs alice, and check the exit code and the output. with: command, env { NAME: "{{value}}" } (read as "$NAME"; the command itself takes no {{name}}), cwd, timeoutMs (60000), expect { exitCode (0), text (in stdout), json }. saves: exitCode, stdout, stderr, json (when stdout is JSON)',
  async (ctx, args) => {
    const command = text(args, 'command');
    const env = envOf(args);
    const cwd = args.cwd === undefined ? undefined : text(args, 'cwd');
    const timeoutMs = args.timeoutMs === undefined ? 60_000 : Number(args.timeoutMs);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) throw new Error('"timeoutMs" must be a number of milliseconds above 0');
    const expect = (args.expect ?? {}) as Record<string, unknown>;
    // A misspelled check would pass every time, so an unknown name fails the step before the command runs.
    for (const k of Object.keys(expect)) if (!CHECKS.has(k)) throw new Error(`shell.run has no check "${k}"; use exitCode, text or json`);
    if (expect.json !== undefined && (expect.json === null || typeof expect.json !== 'object' || Array.isArray(expect.json))) throw new Error('the "json" check must be path: value lines');
    if (cwd !== undefined && !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`the folder ${cwd} under "cwd" does not exist`);
    guardCommand(ctx, args, [command, cwd ?? '', ...Object.values(env)].join('\n'));

    const ran = await runCommand(command, env, cwd, timeoutMs);
    const hide = hider(env, ctx.secrets?.() ?? []);
    // jsonpath output of a Secret is bare values with no name beside them.
    const secretRead = /\bget\s+secrets?\b[^|;&]*\s(?:-o|--output)[ =]?(?!name\b|wide\b)/.test(command);
    const stdout = secretRead ? '[hidden: the command prints a Kubernetes Secret]' : hide(ran.stdout);
    const stderr = hide(ran.stderr);
    const ended = ran.exitCode === null ? `signal ${ran.signal}` : `exit code ${ran.exitCode}`;
    const evidenceText = `$ ${hide(command)}\n${ended}\n\nstdout:\n${stdout}\n\nstderr:\n${stderr}\n`;

    const failed: string[] = [];
    if (ran.stopped !== undefined) failed.push(ran.stopped);
    else {
      const wanted = (Array.isArray(expect.exitCode) ? expect.exitCode : [expect.exitCode ?? 0]).map(Number);
      if (ran.exitCode === null || !wanted.includes(ran.exitCode)) {
        const last = stderr.split('\n').at(-1);
        failed.push(`exit code: the command ended with ${ended}; the step expects ${wanted.join(' or ')}${last ? `. Its last error line: ${last}` : ''}`);
      }
      failed.push(...failedOutput(ran.stdout, stdout, expect));
    }
    if (failed.length > 0) throw Object.assign(new Error(hide(failed.join('\n'))), { evidenceText });
    // Saved values go into the run log, so they come from the output with its secrets hidden.
    return { value: { exitCode: ran.exitCode, stdout, stderr, json: jsonOf(stdout) }, evidenceText };
  },
);
