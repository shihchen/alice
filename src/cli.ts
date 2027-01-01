#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { briefing } from './briefing.js';
import { loadExtensions } from './extend.js';
import { latestRunDir, readRun } from './runlog.js';
import { run } from './runner.js';
import { startServer } from './server.js';
import { loadSettings } from './settings.js';
import './snippets/index.js';
import './tools/index.js';
import { cleanTargets, isLive, targetProblems, targetVars } from './targets.js';
import { findSnippet, listSnippets } from './snippets/registry.js';
import { loadStepFile, StepFileError, whoIsNeeded } from './stepfile.js';
import { strictProblems } from './strict.js';
import type { Answer, Ask, Mode } from './types.js';

const HELP = `alice: run a step file whose steps a script, a person or the Explorer does

  alice run <step file> [--step | --slow | --full] [--pause <ms>] [--from <n>] [--headless] [--fresh] [--runs <dir>]
      --step      wait for Enter before each step
      --slow      pause after each step and slow each browser action (--pause, default 1500 ms)
      --full      run at full speed (default)
      --from <n>  start at step n, with the values the last run saved
      --headless  hide the browser
      --fresh     forget the saved sign-in and start with an empty browser profile
      --confirm-live           start a run against a live tenant without the typed yes
      --tenant <name>          the browser target; steps read {{target.tenant}}, {{target.heroUrl}}, {{target.suntoryUrl}}
      --target <name>=<value>  one more target, such as phone1=emulator-5554; steps read {{target.phone1.id}}
  alice serve [--port <n>] [--steps <dir>] [--runs <dir>] [--headless] [--lan]
      open the run page in a browser: start, answer and annotate a run there (default http://localhost:4600)
      --lan       let other machines open the run page, each with a one-time code that alice prints
  alice check <step file> [--strict]   list the steps and report problems, without running
      --strict    also apply the writer's rules: tags, a "why" on each person step, no tenant, address,
                  device id or written secret, sandbox-only beside a security step, saved names that exist
  alice brief [dir]           one page for a step file writer: the step keys, each snippet with what it takes
                              and saves, the tags in use and what each step file covers
  alice publish <step file> [--no-push]   run the strict check, commit and push the step file alone, print the report's fixed lines
  alice list [dir] [--tag <tag>]   list the step files in a folder (default: steps) with their last result; --tag keeps the files with that tag
  alice snippets              list the snippets a script step can name
  alice briefing <step file> [--runs <dir>]   print the last run as a short text for a Jira card: the expected behavior, the result and each step
`;

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    console.log(HELP);
    return command ? 0 : 2;
  }
  await loadExtensions();
  if (command === 'snippets') {
    for (const s of listSnippets()) console.log(`${s.name.padEnd(26)} ${s.about}`);
    return 0;
  }
  if (command === 'check') return check(rest);
  if (command === 'brief') return brief(rest);
  if (command === 'publish') return publish(rest);
  if (command === 'briefing') return briefingCommand(rest);
  if (command === 'list') return list(rest);
  if (command === 'run') return runCommand(rest);
  if (command === 'serve') return serve(rest);
  console.error(`alice has no command "${command}".\n\n${HELP}`);
  return 2;
}

function check(all: string[]): number {
  const strict = all.includes('--strict');
  const args = all.filter((a) => a !== '--strict');
  if (args.length !== 1) return usage('alice check takes one step file');
  const file = loadStepFile(args[0]);
  console.log(file.name);
  for (const [k, v] of Object.entries(file.needs)) console.log(`  needs ${k}: ${v}`);
  if (file.covers.length > 0) console.log(`  covers ${file.covers.join(', ')}`);
  if (file.tags.length > 0) console.log(`  tags ${file.tags.join(', ')}`);
  let missing = 0;
  file.steps.forEach((step, i) => {
    const doers = [step.by, ...(step.then ?? [])].join(', then ');
    const snippet = step.snippet ? ` (${step.snippet})` : '';
    console.log(`  ${String(i + 1).padStart(3)}. [${doers}] ${step.do}${snippet}`);
    if (step.snippet && !findSnippet(step.snippet)) {
      console.log(`       no snippet is named "${step.snippet}"`);
      missing++;
    }
  });
  for (const line of whoIsNeeded(file)) console.log(line);
  const broken = strict ? strictProblems(file, loadSettings()) : [];
  if (broken.length > 0) console.log(`The strict check found ${broken.length} problem(s):`);
  for (const line of broken) console.log(`  - ${line}`);
  return missing === 0 && broken.length === 0 ? 0 : 1;
}

const KEYS = `STEP FILE KEYS
  top: name (one sentence, the outcome), tags [..], needs { browser: n, mobile: n }, covers [card keys, row ids], tools [network], steps
  step: do (sentence), by (script | person | explorer), then [person] (who takes over when the first doer cannot)
  script step: one of snippet: <name> | api: http.request | security: <check>; with: { keys }; expect: { status, json, header, text }; save: <name>
  person step: why (reason a person does the step), say (words to speak), expect (one yes or no question), ask + save (a typed value)
  values: {{target.tenant}} {{target.heroUrl}} {{target.suntoryUrl}} {{target.ssoUrl}} {{target.phone1.id}} {{env.NAME}} {{<save name>.<value>}}
  targets: tenant is the QA instance name as typed on the run page (the Practice ID is {{target.tenant}}us0); heroUrl, suntoryUrl and ssoUrl are whole addresses built from the tenant; phone1.id is an emulator number, a serial number or an iPhone id
  shell step: snippet: shell.run; with { command, env: { NAME: "{{value}}" }, cwd, timeoutMs }; expect { exitCode, text, json }; the command reads "$NAME" and holds no {{name}}
  api step: with { url, method, headers, body, auth: "window main" }; a security step takes the same keys and sends the attack form of the call`;

function brief(args: string[]): number {
  const dir = args[0] ?? 'steps';
  if (!existsSync(dir)) return usage(`the folder ${dir} does not exist`);
  console.log(KEYS);
  const all = listSnippets();
  console.log('\nSNIPPETS (by: script, snippet: <name>)');
  for (const s of all.filter((s) => !s.name.startsWith('security.'))) console.log(`  ${s.name}: ${s.about}`);
  console.log('\nSECURITY CHECKS (by: script, security: <name without "security.">)');
  for (const s of all.filter((s) => s.name.startsWith('security.'))) console.log(`  ${s.name.slice(9)}: ${s.about}`);
  const tags = new Map<string, number>();
  const files: string[] = [];
  for (const name of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort()) {
    try {
      const file = loadStepFile(join(dir, name));
      for (const t of file.tags) tags.set(t, (tags.get(t) ?? 0) + 1);
      const count = (by: string) => file.steps.filter((s) => s.by === by).length;
      files.push(`  ${name}: ${file.name} | covers ${file.covers.join(', ') || 'nothing named'} | ${count('script')} script, ${count('person')} person, ${count('explorer')} explorer`);
    } catch {
      files.push(`  ${name}: does not parse`);
    }
  }
  console.log(`\nTAGS IN USE\n  ${[...tags].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t} (${n})`).join(', ') || 'none'}`);
  console.log(`\nSTEP FILES in ${dir}\n${files.join('\n') || '  none'}`);
  return 0;
}

function publish(all: string[]): number {
  const push = !all.includes('--no-push');
  const args = all.filter((a) => a !== '--no-push');
  if (args.length !== 1) return usage('alice publish takes one step file');
  const file = loadStepFile(args[0]);
  let root = dirname(file.path);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    root = git('rev-parse', '--show-toplevel');
  } catch {
    return usage(`${file.path} is in no git repository`);
  }
  const path = relative(root, realpathSync(file.path));
  if (!/^steps\/[^/]+\.ya?ml$/.test(path)) return usage(`alice publishes only a step file in the repository's steps folder, and ${path} is elsewhere`);

  const missing = file.steps.filter((s) => s.snippet && !findSnippet(s.snippet)).map((s) => `no snippet is named "${s.snippet}"`);
  const broken = [...missing, ...strictProblems(file, loadSettings())];
  const count = (by: string) => file.steps.filter((s) => s.by === by).length;
  const isNew = git('ls-files', '--', path) === '';
  const needs = Object.entries(file.needs).map(([k, v]) => `${k} ${v}`).join(', ') || 'nothing';
  const person = file.steps.map((s, i) => ({ s, n: i + 1 })).filter(({ s }) => s.by === 'person');
  const report = (check: string, commit: string) => {
    console.log(`STEP FILE: ${file.path} (${isNew ? 'new' : 'changed'}), ${file.steps.length} steps: ${count('script')} script, ${count('person')} person, ${count('explorer')} explorer`);
    console.log(`TAGS: ${file.tags.join(', ')}   NEEDS: ${needs}   COVERS: ${file.covers.join(', ') || 'nothing named'}`);
    console.log(`CHECK: ${check}`);
    console.log(`COMMIT: ${commit}`);
    console.log(`A PERSON DOES: ${person.length === 0 ? 'nothing' : person.map(({ s, n }) => `${n} (${s.why ?? 'no reason'})`).join('; ')}`);
  };
  if (broken.length > 0) {
    report(`alice check --strict found ${broken.length} problem(s)`, 'not committed: the check failed');
    for (const line of broken) console.log(`  - ${line}`);
    return 1;
  }
  let commit: string;
  try {
    git('add', '--', path);
    if (git('status', '--porcelain', '--', path) === '') {
      commit = `${git('log', '-1', '--format=%h', '--', path)}, no change to commit`;
    } else {
      const subject = `${isNew ? 'Add' : 'Change'} the step file ${basename(path).replace(/\.ya?ml$/, '')}`.slice(0, 72);
      git('commit', '-q', '-m', subject, '--', path);
      commit = git('log', '-1', '--format=%h');
    }
    if (push) {
      git('push', '-q');
      commit += ', pushed';
    } else commit += ', not pushed (--no-push)';
  } catch (e) {
    report('alice check --strict exit 0', `not committed or not pushed: ${String((e as { stderr?: string }).stderr ?? (e as Error).message).trim().split('\n').pop()}`);
    return 1;
  }
  report('alice check --strict exit 0', commit);
  return 0;
}

function list(args: string[]): number {
  const wanted: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--tag') wanted.push((args[++i] ?? '').toLowerCase());
    else rest.push(args[i]);
  }
  const dir = rest[0] ?? 'steps';
  const runsRoot = 'runs';
  if (!existsSync(dir)) return usage(`the folder ${dir} does not exist`);
  for (const name of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort()) {
    try {
      const file = loadStepFile(join(dir, name));
      if (!wanted.every((t) => file.tags.includes(t))) continue;
      const count = (by: string) => file.steps.filter((s) => s.by === by).length;
      const last = latestRunDir(runsRoot, file.slug, file.path);
      const end = last ? readRun(last).find((e) => e.kind === 'end') : undefined;
      const result = !last ? 'never run' : !end ? 'last run did not finish' : end.passed ? `passed ${end.at}` : `did not pass ${end.at}`;
      const kind = count('person') > 0 ? 'needs a person' : count('explorer') > 0 ? 'needs the Explorer' : 'suits automation';
      console.log(`${name}\n  ${file.name}${file.tags.length > 0 ? `\n  tags: ${file.tags.join(', ')}` : ''}\n  ${kind}: ${count('script')} script, ${count('person')} person, ${count('explorer')} explorer; ${result}`);
    } catch (e) {
      console.log(`${name}\n  ${(e as Error).message}`);
    }
  }
  return 0;
}

async function runCommand(args: string[]): Promise<number> {
  let path: string | undefined;
  let mode: Mode = 'full';
  let pauseMs = 1500;
  let from = 1;
  let headed = true;
  let fresh = false;
  let runsRoot = 'runs';
  let confirmLive = false;
  const rawTargets: { tenant?: string; heroUrl?: string; suntoryUrl?: string; ssoUrl?: string; devices: Array<{ name: string; kind: string; id: string }>; extra: Record<string, string> } = { devices: [], extra: {} };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--step') mode = 'step';
    else if (a === '--slow') mode = 'slow';
    else if (a === '--full') mode = 'full';
    else if (a === '--headless') headed = false;
    else if (a === '--fresh') fresh = true;
    else if (a === '--pause') pauseMs = Number(args[++i]);
    else if (a === '--from') from = Number(args[++i]);
    else if (a === '--runs') runsRoot = args[++i];
    else if (a === '--tenant') rawTargets.tenant = args[++i];
    else if (a === '--confirm-live') confirmLive = true;
    else if (a === '--target') {
      const [name, ...value] = (args[++i] ?? '').split('=');
      if (!name || value.length === 0) return usage('--target needs name=value');
      if (name === 'heroUrl' || name === 'suntoryUrl' || name === 'ssoUrl') rawTargets[name] = value.join('=');
      else if (/^phone\d*$/.test(name)) rawTargets.devices.push({ name, kind: 'other', id: value.join('=') });
      else rawTargets.extra[name] = value.join('=');
    }
    else if (a.startsWith('--')) return usage(`alice run has no option ${a}`);
    else if (path === undefined) path = a;
    else return usage('alice run takes one step file');
  }
  if (path === undefined) return usage('alice run needs a step file');
  if (!Number.isFinite(pauseMs) || pauseMs < 0) return usage('--pause needs a number of milliseconds');
  if (!runsRoot) return usage('--runs needs a folder');
  if (mode === 'step' && !process.stdin.isTTY) return usage('--step needs a keyboard, and this run has none');

  const file = loadStepFile(path);
  if (!Number.isInteger(from) || from < 1 || from > file.steps.length) {
    return usage(`--from must be a step number from 1 to ${file.steps.length}`);
  }
  const targets = cleanTargets(rawTargets);
  const problems = targetProblems(file, targets, loadSettings());
  if (problems.length > 0) return usage(`${problems.join('\n')}\nName the targets with --tenant <name> and --target <name>=<value>.`);
  const live = isLive(targets, loadSettings(), file);
  if (live && !confirmLive) {
    if (!process.stdin.isTTY) return usage('this target is a live tenant; add --confirm-live to run against live data');
    const typed = await terminalAsk().text(`"${targets.tenant ?? 'This target'}" is a LIVE tenant. Steps will act on live data. Type yes to start: `);
    if (typed.trim().toLowerCase() !== 'yes') return usage('alice did not start the run');
  }
  // An abandoned prompt lets Node exit by itself; this makes that exit a failure.
  process.exitCode = 1;
  console.log(`${file.name}: ${file.steps.length} steps`);
  const summary = await run(file, { mode, pauseMs, from, runsRoot, headed, fresh, target: targetVars(targets, live), ask: terminalAsk(), print: (line) => console.log(line) });

  const c = summary.counts;
  const verdict = summary.passed ? 'PASSED' : summary.stoppedAt ? `STOPPED at step ${summary.stoppedAt}` : 'FINISHED with open answers';
  console.log(`${verdict}: ${c.pass} passed, ${c.fail} failed, ${c['not-sure']} not sure`);
  console.log(`Evidence: ${summary.dir}`);
  if (summary.stoppedAt) {
    // The resume line repeats the targets, so a pasted line starts against the same tenant and phones.
    const quote = (v: string) => (/^[A-Za-z0-9_.:\/=@-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`);
    const again = [
      ...(rawTargets.tenant ? ['--tenant', quote(rawTargets.tenant)] : []),
      ...(['heroUrl', 'suntoryUrl', 'ssoUrl'] as const).flatMap((k) => (rawTargets[k] ? ['--target', quote(`${k}=${rawTargets[k]}`)] : [])),
      ...rawTargets.devices.flatMap((d) => ['--target', quote(`${d.name}=${d.id}`)]),
      ...Object.entries(rawTargets.extra).flatMap(([k, v]) => ['--target', quote(`${k}=${v}`)]),
    ];
    console.log(`Resume with: alice run ${[path, ...again, '--from', String(summary.stoppedAt)].join(' ')}`);
  }
  return summary.passed ? 0 : 1;
}

async function serve(args: string[]): Promise<number> {
  const settings = loadSettings();
  let port = settings.port;
  let stepsDir = 'steps';
  let runsRoot = 'runs';
  let headed = true;
  let lan = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--port') port = Number(args[++i]);
    else if (a === '--steps') stepsDir = args[++i];
    else if (a === '--runs') runsRoot = args[++i];
    else if (a === '--headless') headed = false;
    else if (a === '--lan') lan = true;
    else return usage(`alice serve has no option ${a}`);
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) return usage('--port needs a port number');
  if (!stepsDir || !existsSync(stepsDir)) return usage(`the folder ${stepsDir} does not exist; start alice serve in the alice repo or name --steps`);
  const server = await startServer({ stepsDir, runsRoot, headed, settings, port, host: lan ? '0.0.0.0' : '127.0.0.1', print: (line) => console.log(line) });
  console.log(`The run page is at http://localhost:${port}  (Ctrl-C stops alice and closes the test windows)`);
  if (lan) console.log(`Other machines open http://${hostname()}:${port} and type the code that alice prints here.`);
  await new Promise<void>((done) => {
    process.once('SIGINT', () => server.close(() => done()));
    process.once('SIGTERM', () => server.close(() => done()));
    // Open event streams would keep close() waiting, so they end with the server.
    process.once('SIGINT', () => server.closeAllConnections());
    process.once('SIGTERM', () => server.closeAllConnections());
  });
  return 0;
}

function terminalAsk(): Ask {
  const question = async (prompt: string): Promise<string> => {
    if (!process.stdin.isTTY) throw new Error('the step needs a person at the keyboard, and this run has no keyboard');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await new Promise<string>((resolve, reject) => {
        // Ctrl-C and Ctrl-D close the prompt without an answer; the run must fail, never hang or pass.
        rl.once('SIGINT', () => rl.close());
        rl.once('close', () => reject(new Error('the tester left the prompt')));
        rl.question(prompt).then(resolve, reject);
      });
    } finally {
      rl.close();
    }
  };
  return {
    async enter(prompt) {
      await question(prompt);
    },
    async text(prompt) {
      return question(prompt);
    },
    async choice(prompt): Promise<Answer> {
      for (;;) {
        const a = (await question(`${prompt} [y]es / [n]o / not [s]ure: `)).trim().toLowerCase();
        if (a === 'y' || a === 'yes') return 'yes';
        if (a === 'n' || a === 'no') return 'no';
        if (a === 's' || a === 'not sure') return 'not sure';
      }
    },
  };
}

function briefingCommand(args: string[]): number {
  const runsAt = args.indexOf('--runs');
  const runsRoot = runsAt >= 0 ? args[runsAt + 1] : 'runs';
  const paths = args.filter((a, i) => !a.startsWith('--') && (runsAt < 0 || i !== runsAt + 1));
  if (paths.length !== 1) return usage('alice briefing takes one step file');
  const file = loadStepFile(paths[0]);
  const dir = latestRunDir(runsRoot, file.slug, file.path);
  process.stdout.write(briefing(file, dir ? readRun(dir) : []));
  return 0;
}

function usage(message: string): number {
  console.error(message);
  return 2;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    console.error(e instanceof StepFileError ? e.message : `alice stopped: ${(e as Error).message}`);
    process.exitCode = e instanceof StepFileError ? 2 : 1;
  },
);
