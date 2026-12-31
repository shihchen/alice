import { basename, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { RunLog, savedBefore } from './runlog.js';
import { MAIN, Session } from './session.js';
import { findSnippet, type SnippetContext } from './snippets/registry.js';
import type { Ask, Doer, Mode, Outcome, Step, StepFile, StepResult } from './types.js';
import { render } from './vars.js';

export type ExplorerDoer = (step: Step, ctx: SnippetContext) => Promise<StepResult>;

export interface RunOptions {
  mode: Mode;
  pauseMs: number;
  from: number;
  runsRoot: string;
  headed: boolean;
  fresh?: boolean;
  ask: Ask;
  print: (line: string) => void;
  explorer?: ExplorerDoer;
  session?: Session;
}

export interface RunSummary {
  dir: string;
  passed: boolean;
  counts: Record<Outcome, number>;
  stoppedAt?: number;
}

export async function run(file: StepFile, opts: RunOptions): Promise<RunSummary> {
  const total = file.steps.length;
  if (!Number.isInteger(opts.from) || opts.from < 1 || opts.from > total) {
    throw new Error(`--from must be a step number from 1 to ${total}`);
  }

  const vars: Record<string, unknown> = opts.from > 1 ? savedBefore(opts.runsRoot, file.slug, file.path, opts.from) : {};
  const log = new RunLog(opts.runsRoot, file.slug);
  const session = opts.session ?? new Session({ headed: opts.headed, slowMoMs: opts.mode === 'slow' ? opts.pauseMs : 0, fresh: opts.fresh });
  const ctx: SnippetContext = { session, vars };
  const counts: Record<Outcome, number> = { pass: 0, fail: 0, 'not-sure': 0 };
  let stoppedAt: number | undefined;

  log.write({ kind: 'start', name: file.name, file: file.path, steps: total, from: opts.from, mode: opts.mode });
  if (opts.from > 1) log.write({ kind: 'carried', vars });

  try {
    for (let n = opts.from; n <= total; n++) {
      const planned = file.steps[n - 1];
      opts.print(`Step ${n} of ${total} [${planned.by}] ${safeRender(planned.do, vars)}`);
      if (opts.mode === 'step' && planned.by !== 'person') await opts.ask.enter('  Press Enter to run this step ');

      const started = performance.now();
      const done = await doWithFallbacks(planned, ctx, opts);
      const ms = Math.round(performance.now() - started);

      const evidence: string[] = [];
      if (done.result.evidenceText !== undefined) {
        const name = log.evidenceName(n, 'txt');
        log.saveText(name, done.result.evidenceText);
        evidence.push(name);
      }
      if (session.hasPage()) {
        const nameOf = (page: string) => log.evidenceName(n, page === MAIN ? 'png' : `${page}.png`);
        // A screenshot that fails must never turn a passed step into a failed one.
        const shots = await session.screenshots((page) => join(log.dir, nameOf(page))).catch(() => []);
        evidence.push(...shots.map((path) => basename(path)));
      }

      const outcome = done.result.outcome;
      const saved = planned.save !== undefined && outcome !== 'fail' && done.result.value !== undefined;
      if (saved) vars[planned.save!] = done.result.value;

      counts[outcome]++;
      log.write({
        kind: 'step',
        n,
        do: safeRender(planned.do, vars),
        planned: planned.by,
        by: done.by,
        tried: done.tried,
        outcome,
        ms,
        error: outcome === 'fail' ? done.result.note : undefined,
        evidence,
        save: saved ? { name: planned.save, value: done.result.value } : undefined,
      });

      const who = done.by === planned.by ? '' : ` by ${done.by}`;
      opts.print(`  ${outcome === 'not-sure' ? 'not sure' : outcome}${who}, ${(ms / 1000).toFixed(1)} s`);

      if (outcome === 'fail') {
        // Later steps build on this one, so the run stops here and --from picks it up again.
        stoppedAt = n;
        break;
      }
      if (opts.mode === 'slow' && n < total) await sleep(opts.pauseMs);
    }
  } catch (e) {
    // A run that someone abandons at a prompt still ends its log, so nobody reads a half log as a pass.
    log.write({ kind: 'end', passed: false, counts, aborted: (e as Error).message });
    throw e;
  } finally {
    if (!opts.session) await session.close();
  }

  const passed = stoppedAt === undefined && counts['not-sure'] === 0;
  log.write({ kind: 'end', passed, counts, stoppedAt });
  return { dir: log.dir, passed, counts, stoppedAt };
}

async function doWithFallbacks(
  planned: Step,
  ctx: SnippetContext,
  opts: RunOptions,
): Promise<{ by: Doer; tried: Doer[]; result: StepResult }> {
  const doers: Doer[] = [planned.by, ...(planned.then ?? [])];
  const tried: Doer[] = [];
  let last: StepResult = { outcome: 'fail', note: 'no doer ran' };
  let by: Doer = planned.by;

  for (const doer of doers) {
    by = doer;
    tried.push(doer);
    try {
      last = await doStep(doer, render(planned, withEnv(ctx.vars)), ctx, opts);
    } catch (e) {
      const err = e as Error & { evidenceText?: string };
      last = { outcome: 'fail', note: redact(err.message, planned.with, ctx.vars), evidenceText: err.evidenceText };
    }
    if (last.outcome !== 'fail') break;
    // The run log keeps the whole message; the screen shows its first line.
    opts.print(`  ${doer} failed: ${(last.note ?? '').split('\n')[0]}`);
    // A person's "no" is the final word on a step; no other doer overrules it.
    if (doer === 'person') break;
  }
  return { by, tried, result: last };
}

async function doStep(doer: Doer, step: Step, ctx: SnippetContext, opts: RunOptions): Promise<StepResult> {
  if (doer === 'script') {
    const found = findSnippet(step.snippet ?? '');
    if (!found) throw new Error(`no snippet is named "${step.snippet}"`);
    const out = (await found.run(ctx, step.with ?? {})) ?? {};
    return { outcome: 'pass', value: out.value, evidenceText: out.evidenceText };
  }

  if (doer === 'explorer') {
    if (!opts.explorer) throw new Error('no Explorer is attached to this run');
    return opts.explorer(step, ctx);
  }

  if (step.say) opts.print(`  Say: "${step.say}"`);
  if (step.ask) {
    const typed = (await opts.ask.text(`  ${step.ask}: `)).trim();
    if (typed === '') return { outcome: 'fail', note: 'the person typed no answer' };
    return { outcome: 'pass', value: typed };
  }
  const answer = await opts.ask.choice(`  ${step.expect ?? 'Did the step work?'}`);
  if (answer === 'yes') return { outcome: 'pass' };
  if (answer === 'no') return { outcome: 'fail', note: 'the person answered no' };
  return { outcome: 'not-sure', note: 'the person answered not sure' };
}

const PLAIN_KEYS = new Set(['url', 'selector', 'text', 'method', 'expectStatus', 'as', 'from', 'seat', 'state', 'destination', 'heroUrl', 'suntoryUrl', 'timeoutMs']);

// A tool's error message can quote what the step sent, such as a typed password or a token header.
function redact(message: string, args: Record<string, unknown> | undefined, vars: Record<string, unknown>): string {
  const secrets = new Set<string>();
  const collect = (value: unknown, plain: boolean): void => {
    if (typeof value === 'string') {
      if (plain) return;
      for (const part of [value, ...value.split(/\s+/)]) if (part.length >= 4 && !/^(bearer|basic)$/i.test(part)) secrets.add(part);
    } else if (Array.isArray(value)) {
      value.forEach((v) => collect(v, plain));
    } else if (value !== null && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) collect(v, plain && PLAIN_KEYS.has(k));
    }
  };
  let rendered: unknown = args;
  try {
    rendered = render(args, withEnv(vars));
  } catch {
    // The step failed while filling its values; the unfilled text holds no secret.
  }
  for (const [k, v] of Object.entries((rendered as Record<string, unknown>) ?? {})) collect(v, PLAIN_KEYS.has(k));
  let out = message;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) out = out.split(secret).join('[hidden]');
  return out;
}

// {{env.NAME}} reads the machine's environment at the moment of use, so a login never enters a step file or the saved values.
function withEnv(vars: Record<string, unknown>): Record<string, unknown> {
  return { ...vars, env: process.env };
}

function safeRender(text: string, vars: Record<string, unknown>): string {
  try {
    return String(render(text, vars));
  } catch {
    return text;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
