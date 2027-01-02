import { basename, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { isSecretName } from './redact.js';
import { RunLog, savedBefore } from './runlog.js';
import { MAIN, Session, type RecordOptions } from './session.js';
import { findSnippet, type SnippetContext } from './snippets/registry.js';
import { findTool, type ToolContext } from './tools/registry.js';
import { pastedValue } from './stepfile.js';
import type { Ask, Doer, Mode, Outcome, Step, StepFile, StepResult } from './types.js';
import { clientTokens, keys, sessions } from './vault.js';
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
  target?: Record<string, unknown>;
}

export interface RunSummary {
  dir: string;
  passed: boolean;
  counts: Record<Outcome, number>;
  stoppedAt?: number;
  skipped?: number[];
}

export interface LiveRunOptions {
  runsRoot: string;
  headed: boolean;
  fresh?: boolean;
  slowMoMs?: number;
  ask: Ask;
  print: (line: string) => void;
  explorer?: ExplorerDoer;
  session?: Session;
  record?: RecordOptions;
  vars?: Record<string, unknown>;
  start?: Record<string, unknown>;
  from?: number;
}

export interface StepChange {
  by?: Doer;
  with?: Record<string, unknown>;
}

export interface StepEntry {
  kind: 'step';
  n: number;
  do: string;
  planned: Doer;
  by: Doer;
  tried: Doer[];
  outcome: Outcome | 'skip';
  ms: number;
  attempt: number;
  error?: string;
  evidence: string[];
  save?: { name: string; value: unknown; hidden?: boolean };
  changed?: { by?: Doer; with?: string[] };
}

export interface ToolEntry {
  kind: 'tool';
  tool: string;
  n: number;
  text?: string;
  files?: string[];
  summary?: string;
}

export type RunEvent =
  | { type: 'step-start'; n: number }
  | { type: 'step'; entry: StepEntry }
  | { type: 'tool'; entry: ToolEntry }
  | { type: 'print'; line: string }
  | { type: 'end'; summary: RunSummary };

type Deps = Pick<LiveRunOptions, 'ask' | 'print' | 'explorer'>;

// One run that takes commands one at a time: the terminal loop and the run page are two front ends of it.
export class LiveRun {
  readonly log: RunLog;
  readonly session: Session;
  readonly vars: Record<string, unknown>;
  readonly last = new Map<number, StepEntry>();
  readonly ctx: SnippetContext;
  running: number | undefined;
  summary: RunSummary | undefined;
  readonly toolEntries: ToolEntry[] = [];
  readonly switches = new Map<string, { run: boolean; steps: Set<number> }>();
  private readonly attempts = new Map<number, number>();
  private readonly hidden = new Set<string>();

  // What a title on the screen or in the log may show: a hidden value reads [hidden].
  shownVars(): Record<string, unknown> {
    return Object.fromEntries(Object.entries(this.vars).map(([k, v]) => [k, this.hidden.has(k) ? '[hidden]' : v]));
  }
  private readonly listeners = new Set<(e: RunEvent) => void>();
  private readonly deps: Deps;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(readonly file: StepFile, private readonly opts: LiveRunOptions) {
    this.vars = opts.vars ?? {};
    // A sign-in that an earlier run kept must never serve this run, which may point at another tenant.
    keys.clear();
    sessions.clear();
    clientTokens.clear();
    this.log = new RunLog(opts.runsRoot, file.slug);
    this.session = opts.session ?? new Session({ headed: opts.headed, slowMoMs: opts.slowMoMs ?? 0, fresh: opts.fresh, record: opts.record });
    for (const name of file.tools) this.switches.set(name, { run: true, steps: new Set() });
    this.ctx = { session: this.session, vars: this.vars, secrets: () => [...this.hidden].map((k) => String(this.vars[k])) };
    this.deps = { ask: opts.ask, explorer: opts.explorer, print: (line) => this.print(line) };
    this.log.write({ kind: 'start', name: file.name, file: file.path, steps: file.steps.length, ...opts.start });
  }

  get dir(): string {
    return this.log.dir;
  }

  on(listener: (e: RunEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  print(line: string): void {
    this.opts.print(line);
    this.emit({ type: 'print', line });
  }

  // Two commands never drive the same browser at once, so every command waits for the one before it.
  enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work, work);
    this.tail = next.catch(() => undefined);
    return next;
  }

  runStep(n: number, change?: StepChange): Promise<StepEntry> {
    return this.enqueue(() => this.doStepNow(n, change));
  }

  skip(n: number): Promise<StepEntry> {
    return this.enqueue(async () => {
      const planned = this.stepAt(n);
      const entry: StepEntry = {
        kind: 'step', n, do: safeRender(planned.do, this.shownVars()), planned: planned.by, by: planned.by, tried: [],
        outcome: 'skip', ms: 0, attempt: this.nextAttempt(n), evidence: [],
      };
      this.record(entry);
      return entry;
    });
  }

  end(extra: { stoppedAt?: number; aborted?: string } = {}): Promise<RunSummary> {
    return this.enqueue(async () => {
      if (this.summary) return this.summary;
      const counts: Record<Outcome, number> = { pass: 0, fail: 0, 'not-sure': 0 };
      const skipped: number[] = [];
      for (const entry of this.last.values()) {
        if (entry.outcome === 'skip') skipped.push(entry.n);
        else counts[entry.outcome]++;
      }
      // A run that started at step N answers for step N to the last step; the run before it answers for the earlier steps.
      const first = this.opts.from ?? 1;
      const covered = this.last.size > 0 && this.file.steps.every((_, i) => i + 1 < first || this.last.get(i + 1)?.outcome === 'pass');
      const passed = extra.aborted === undefined && extra.stoppedAt === undefined && covered;
      this.log.write({ kind: 'end', passed, counts, stoppedAt: extra.stoppedAt, aborted: extra.aborted, skipped: skipped.length > 0 ? skipped : undefined });
      if (!this.opts.session) await this.session.close();
      this.summary = { dir: this.dir, passed, counts, stoppedAt: extra.stoppedAt, skipped: skipped.length > 0 ? skipped : undefined };
      this.emit({ type: 'end', summary: this.summary });
      return this.summary;
    });
  }

  setSwitch(name: string, on: boolean, n?: number): void {
    if (findTool(name)?.kind !== 'switch') throw new Error(`no switch tool is named "${name}"`);
    const state = this.switches.get(name) ?? { run: false, steps: new Set<number>() };
    if (n === undefined) state.run = on;
    else if (on) state.steps.add(n);
    else state.steps.delete(n);
    this.switches.set(name, state);
  }

  isOn(name: string, n: number): boolean {
    const state = this.switches.get(name);
    return state !== undefined && (state.run || state.steps.has(n));
  }

  // A note or a screenshot never waits behind a running step: the tester adds one while a step waits for an answer.
  async useTool(name: string, n: number, input: Record<string, unknown> = {}): Promise<ToolEntry> {
    const found = findTool(name);
    if (!found?.run) throw new Error(`no step tool with a button is named "${name}"`);
    this.stepAt(n);
    const record = await found.run(this.toolContext(n, input));
    return this.recordTool(name, n, record ?? {});
  }

  private toolContext(n: number, input: Record<string, unknown> = {}): ToolContext {
    const attempt = this.attempts.get(n) ?? 1;
    const tag = attempt > 1 ? `try${attempt}.` : '';
    return { live: this, n, input, fileName: (ext) => this.log.evidenceName(n, `${tag}${ext}`) };
  }

  private recordTool(name: string, n: number, record: { text?: string; files?: string[]; summary?: string }): ToolEntry {
    const entry: ToolEntry = { kind: 'tool', tool: name, n, text: record.text, files: record.files, summary: record.summary };
    this.toolEntries.push(entry);
    this.log.write(entry as unknown as Record<string, unknown> & { kind: 'tool' });
    this.emit({ type: 'tool', entry });
    return entry;
  }

  private stepAt(n: number): Step {
    const step = this.file.steps[n - 1];
    if (!Number.isInteger(n) || !step) throw new Error(`the step file has no step ${n}; it has ${this.file.steps.length} steps`);
    if (this.summary) throw new Error('this run has ended');
    return step;
  }

  private nextAttempt(n: number): number {
    const attempt = (this.attempts.get(n) ?? 0) + 1;
    this.attempts.set(n, attempt);
    return attempt;
  }

  private record(entry: StepEntry): void {
    this.last.set(entry.n, entry);
    this.log.write(entry as unknown as Record<string, unknown> & { kind: 'step' });
    this.emit({ type: 'step', entry });
  }

  private emit(e: RunEvent): void {
    for (const listener of this.listeners) listener(e);
  }

  private async doStepNow(n: number, change?: StepChange): Promise<StepEntry> {
    const base = this.stepAt(n);
    const planned: Step = change
      ? { ...base, by: change.by ?? base.by, then: change.by ? undefined : base.then, with: change.with ?? base.with }
      : base;
    const attempt = this.nextAttempt(n);
    this.running = n;
    this.emit({ type: 'step-start', n });
    const switched = [...this.switches.keys()].filter((name) => this.isOn(name, n)).map((name) => findTool(name)).filter((t) => t !== undefined);
    try {
      for (const t of switched) await t.beforeStep?.(this.toolContext(n)).catch(() => undefined);
      const started = performance.now();
      const done = await doWithFallbacks(planned, this.ctx, this.deps);
      const ms = Math.round(performance.now() - started);
      for (const t of switched) {
        // A tool that fails must never turn a passed step into a failed one.
        const record = await t.afterStep?.(this.toolContext(n)).catch((e: Error) => ({ summary: `the ${t.label} tool failed: ${e.message}` }));
        if (record) this.recordTool(t.name, n, record);
      }

      // A retry keeps the evidence of the try before it.
      const tag = attempt > 1 ? `try${attempt}.` : '';
      const evidence: string[] = [];
      if (done.result.evidenceText !== undefined) {
        const name = this.log.evidenceName(n, `${tag}txt`);
        this.log.saveText(name, done.result.evidenceText);
        evidence.push(name);
      }
      if (this.session.hasPage()) {
        const nameOf = (page: string) => this.log.evidenceName(n, page === MAIN ? `${tag}png` : `${tag}${page}.png`);
        // A screenshot that fails must never turn a passed step into a failed one.
        const shots = await this.session.screenshots((page) => join(this.log.dir, nameOf(page))).catch(() => []);
        evidence.push(...shots.map((path) => basename(path)));
      }

      const outcome = done.result.outcome;
      const saved = planned.save !== undefined && outcome !== 'fail' && done.result.value !== undefined;
      if (saved) this.vars[planned.save!] = done.result.value;
      // A typed password or code serves the later steps of this run from memory and never reaches the run log.
      const hide = saved && savesSecret(planned);
      if (hide) this.hidden.add(planned.save!);
      const shown = this.shownVars();

      const entry: StepEntry = {
        kind: 'step',
        n,
        do: safeRender(planned.do, shown),
        planned: base.by,
        by: done.by,
        tried: done.tried,
        outcome,
        ms,
        attempt,
        error: outcome === 'fail' ? done.result.note : undefined,
        evidence,
        save: saved ? (hide ? { name: planned.save!, value: '[hidden]', hidden: true } : { name: planned.save!, value: done.result.value }) : undefined,
        // The values of a one-try change stay out of the log: a tester may have typed a password there.
        changed: change ? { by: change.by, with: change.with ? Object.keys(change.with) : undefined } : undefined,
      };
      this.record(entry);
      return entry;
    } finally {
      this.running = undefined;
    }
  }
}

export function savesSecret(step: Step): boolean {
  if (step.save === undefined) return false;
  return isSecretName(step.save) || (typeof step.ask === 'string' && /pass(word|code|phrase)|secret|token|\bpin\b|\bcode\b/i.test(step.ask));
}

export async function run(file: StepFile, opts: RunOptions): Promise<RunSummary> {
  const total = file.steps.length;
  if (!Number.isInteger(opts.from) || opts.from < 1 || opts.from > total) {
    throw new Error(`--from must be a step number from 1 to ${total}`);
  }

  const vars: Record<string, unknown> = opts.from > 1 ? savedBefore(opts.runsRoot, file.slug, file.path, opts.from) : {};
  if (opts.target) vars.target = opts.target;
  const live = new LiveRun(file, {
    runsRoot: opts.runsRoot, headed: opts.headed, fresh: opts.fresh, slowMoMs: opts.mode === 'slow' ? opts.pauseMs : 0,
    ask: opts.ask, print: opts.print, explorer: opts.explorer, session: opts.session, vars,
    start: { from: opts.from, mode: opts.mode },
    from: opts.from,
  });
  if (opts.from > 1) live.log.write({ kind: 'carried', vars });
  let stoppedAt: number | undefined;

  try {
    for (let n = opts.from; n <= total; n++) {
      const planned = file.steps[n - 1];
      opts.print(`Step ${n} of ${total} [${planned.by}] ${safeRender(planned.do, live.shownVars())}`);
      if (opts.mode === 'step' && planned.by !== 'person') await opts.ask.enter('  Press Enter to run this step ');

      const entry = await live.runStep(n);
      const who = entry.by === planned.by ? '' : ` by ${entry.by}`;
      opts.print(`  ${entry.outcome === 'not-sure' ? 'not sure' : entry.outcome}${who}, ${(entry.ms / 1000).toFixed(1)} s`);

      if (entry.outcome === 'fail') {
        // Later steps build on this one, so the run stops here and --from picks it up again.
        stoppedAt = n;
        break;
      }
      if (opts.mode === 'slow' && n < total) await sleep(opts.pauseMs);
    }
  } catch (e) {
    // A run that someone abandons at a prompt still ends its log, so nobody reads a half log as a pass.
    await live.end({ aborted: (e as Error).message });
    throw e;
  }
  return live.end({ stoppedAt });
}

async function doWithFallbacks(
  planned: Step,
  ctx: SnippetContext,
  opts: Deps,
): Promise<{ by: Doer; tried: Doer[]; result: StepResult }> {
  const doers: Doer[] = [planned.by, ...(planned.then ?? [])];
  const tried: Doer[] = [];
  let last: StepResult = { outcome: 'fail', note: 'no doer ran' };
  let by: Doer = planned.by;

  for (const doer of doers) {
    by = doer;
    tried.push(doer);
    try {
      // The run page can change a step's values for one try, and that change never went through the step file's checks.
      const pasted = pastedValue(planned.snippet, planned.with);
      if (pasted && doer === 'script') throw new Error(`the step ${pasted}`);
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

async function doStep(doer: Doer, step: Step, ctx: SnippetContext, opts: Deps): Promise<StepResult> {
  if (doer === 'script') {
    const found = findSnippet(step.snippet ?? '');
    if (!found) throw new Error(`no snippet is named "${step.snippet}"`);
    const args = typeof step.expect === 'object' ? { ...step.with, expect: step.expect } : (step.with ?? {});
    const out = (await found.run(ctx, args)) ?? {};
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
  const answer = await opts.ask.choice(`  ${typeof step.expect === 'string' ? step.expect : 'Did the step work?'}`);
  if (answer === 'yes') return { outcome: 'pass' };
  if (answer === 'no') return { outcome: 'fail', note: 'the person answered no' };
  return { outcome: 'not-sure', note: 'the person answered not sure' };
}

const PLAIN_KEYS = new Set(['url', 'selector', 'text', 'method', 'expectStatus', 'as', 'from', 'seat', 'state', 'destination', 'heroUrl', 'suntoryUrl', 'ssoUrl', 'timeoutMs', 'auth', 'expect', 'session', 'key', 'clientId', 'redirectUri', 'scopes', 'otherTenant', 'names', 'skip', 'live', 'command', 'cwd', 'extension', 'clinic', 'clinics', 'field', 'item', 'menuLabel', 'number', 'match', 'reason', 'personId', 'patientId', 'package', 'app', 'apk', 'route', 'id', 'testId', 'phone', 'kind', 'port', 'server', 'ticked', 'folder', 'seconds', 'inbound', 'outbound', 'bound', 'lifetime', 'prefix', 'scope', 'name', 'operatory', 'patient', 'toOperatory', 'toTime', 'toDate', 'date', 'time', 'to', 'provider', 'procedure', 'recare', 'section', 'view', 'button', 'only', 'color', 'operatoryId', 'providerId', 'minutes', 'description', 'daysOverdue', 'days', 'weekday', 'username', 'dates', 'lineItems', 'insurance', 'total', 'amount', 'then', 'carrier', 'status', 'tag', 'type', 'claimId', 'header', 'percent', 'deductible', 'payer', 'after', 'option', 'note', 'kind', 'details', 'balance', 'confirm', 'item', 'button', 'opens', 'owing', 'credit', 'question', 'amounts', 'section', 'row', 'production', 'adjustments', 'payments', 'overpayments', 'paymentRefunds', 'deposits', 'creditRefunds', 'debitAdjustment', 'creditAdjustment', 'report', 'procedures', 'cost']);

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
