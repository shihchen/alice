import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readRun } from '../src/runlog.js';
import { LiveRun, run, type RunOptions } from '../src/runner.js';
import { Session } from '../src/session.js';
import '../src/snippets/index.js';
import { snippet } from '../src/snippets/registry.js';
import { parseStepFile } from '../src/stepfile.js';
import type { Answer } from '../src/types.js';

const calls: string[] = [];
snippet('t.make', 'test: return a value', async (_ctx, args) => {
  calls.push(`make:${JSON.stringify(args)}`);
  return { value: { id: 7, name: 'Maria' } };
});
snippet('t.use', 'test: record the arguments', async (_ctx, args) => {
  calls.push(`use:${JSON.stringify(args)}`);
});
snippet('t.leak', 'test: fail with a message that quotes its arguments', async (_ctx, args) => {
  throw new Error(`fill("${args.value}") on ${args.selector} failed; header ${(args.headers as any).authorization}`);
});
snippet('t.break', 'test: always fail', async () => {
  throw new Error('the button is missing');
});

function options(answers: Answer[] = [], extra: Partial<RunOptions> = {}, typed: string[] = []): RunOptions & { lines: string[]; asked: string[] } {
  const lines: string[] = [];
  const asked: string[] = [];
  return {
    mode: 'full',
    pauseMs: 0,
    from: 1,
    runsRoot: mkdtempSync(join(tmpdir(), 'alice-')),
    headed: false,
    session: new Session({ headed: false, slowMoMs: 0 }),
    print: (line) => lines.push(line),
    ask: {
      enter: async (prompt) => void asked.push(prompt),
      text: async (prompt) => {
        asked.push(prompt);
        return typed.shift() ?? '';
      },
      choice: async (prompt) => {
        asked.push(prompt);
        const next = answers.shift();
        if (!next) throw new Error('the test gave no answer');
        return next;
      },
    },
    lines,
    asked,
    ...extra,
  };
}

const file = (steps: string, path = 'steps/t.yaml') => parseStepFile(`name: t\nsteps:\n${steps}`, path);

describe('run', () => {
  it('passes saved values to later steps and keeps their type', async () => {
    calls.length = 0;
    const o = options();
    const summary = await run(
      file(`
  - {do: make, by: script, snippet: t.make, save: patient}
  - {do: "use {{patient.name}}", by: script, snippet: t.use, with: {id: "{{patient.id}}", hello: "Hi {{patient.name}}"}}`),
      o,
    );
    expect(summary.passed).toBe(true);
    expect(calls[1]).toBe('use:{"id":7,"hello":"Hi Maria"}');
    expect(o.lines).toContain('Step 2 of 2 [script] use Maria');
  });

  it('stops at the first failed step and names it', async () => {
    calls.length = 0;
    const o = options();
    const summary = await run(
      file(`
  - {do: break, by: script, snippet: t.break}
  - {do: never, by: script, snippet: t.use}`),
      o,
    );
    expect(summary.passed).toBe(false);
    expect(summary.stoppedAt).toBe(1);
    expect(calls).toEqual([]);
    const step = readRun(summary.dir).find((e) => e.kind === 'step')!;
    expect(step.outcome).toBe('fail');
    expect(step.error).toBe('the button is missing');
  });

  it('falls back from a broken script to a person and records who did the step', async () => {
    const o = options(['yes']);
    const summary = await run(file(`\n  - {do: click, by: script, snippet: t.break, then: [explorer, person]}`), o);
    expect(summary.passed).toBe(true);
    const step = readRun(summary.dir).find((e) => e.kind === 'step')!;
    expect(step.planned).toBe('script');
    expect(step.by).toBe('person');
    expect(step.tried).toEqual(['script', 'explorer', 'person']);
    expect(o.lines).toContain('  explorer failed: no Explorer is attached to this run');
  });

  it('shows the speech line and treats "no" as a failure and "not sure" as an open answer', async () => {
    const o = options(['not sure', 'no']);
    const summary = await run(
      file(`
  - {do: call, by: person, say: "Hi, this is Maria.", expect: "Did you hear the ring?"}
  - {do: mute, by: person}`),
      o,
    );
    expect(o.lines).toContain('  Say: "Hi, this is Maria."');
    expect(o.asked[0]).toBe('  Did you hear the ring?');
    expect(summary.counts).toEqual({ pass: 0, fail: 1, 'not-sure': 1 });
    expect(summary.stoppedAt).toBe(2);
  });

  it('does not pass a run that holds a "not sure"', async () => {
    const summary = await run(file(`\n  - {do: listen, by: person}`), options(['not sure']));
    expect(summary.stoppedAt).toBeUndefined();
    expect(summary.passed).toBe(false);
  });

  it('uses an attached Explorer', async () => {
    const o = options([], { explorer: async () => ({ outcome: 'pass', value: 'found' }) });
    const summary = await run(file(`\n  - {do: find, by: explorer, save: where}\n  - {do: "{{where}}", by: script, snippet: t.use, with: {w: "{{where}}"}}`), o);
    expect(summary.passed).toBe(true);
  });

  it('waits for Enter before script steps in step mode', async () => {
    const o = options(['yes'], { mode: 'step' });
    await run(file(`\n  - {do: a, by: script, snippet: t.use}\n  - {do: b, by: person}`), o);
    expect(o.asked).toEqual(['  Press Enter to run this step ', '  Did the step work?']);
  });

  it('resumes from a step with the values the last run saved, also after a second resume', async () => {
    const steps = `
  - {do: make, by: script, snippet: t.make, save: patient}
  - {do: break, by: script, snippet: t.break}
  - {do: use, by: script, snippet: t.use, with: {id: "{{patient.id}}"}}`;
    const o = options();
    const first = await run(file(steps), o);
    expect(first.stoppedAt).toBe(2);

    calls.length = 0;
    const second = await run(file(steps), { ...o, from: 3 });
    expect(second.passed).toBe(true);
    expect(calls).toEqual(['use:{"id":7}']);

    calls.length = 0;
    await new Promise((r) => setTimeout(r, 5));
    const third = await run(file(steps), { ...o, from: 3 });
    expect(third.passed).toBe(true);
    expect(calls).toEqual(['use:{"id":7}']);
  });

  it('keeps earlier values when a resume in between fails', async () => {
    const steps = `
  - {do: make, by: script, snippet: t.make, save: patient}
  - {do: ask, by: person}
  - {do: make again, by: script, snippet: t.make, save: later}
  - {do: use, by: script, snippet: t.use, with: {id: "{{later.id}}"}}`;
    const o = options(['yes', 'no']);
    expect((await run(file(steps), o)).passed).toBe(true);
    await new Promise((r) => setTimeout(r, 5));
    expect((await run(file(steps), { ...o, from: 2 })).stoppedAt).toBe(2);
    await new Promise((r) => setTimeout(r, 5));
    expect((await run(file(steps), { ...o, from: 4 })).passed).toBe(true);
  });

  it('never resumes with the values of another step file that shares the file name', async () => {
    const o = options();
    await run(file(`\n  - {do: make, by: script, snippet: t.make, save: patient}\n  - {do: use, by: script, snippet: t.use, with: {id: "{{patient.id}}"}}`, 'a/t.yaml'), o);
    await new Promise((r) => setTimeout(r, 5));
    const other = await run(file(`\n  - {do: other, by: script, snippet: t.use}\n  - {do: use, by: script, snippet: t.use, with: {id: "{{patient.id}}"}}`, 'b/t.yaml'), { ...o, from: 2 });
    expect(other.stoppedAt).toBe(2);
  });

  it('ends the run log when someone abandons a prompt', async () => {
    const o = options([], { mode: 'step' });
    o.ask.enter = async () => {
      throw new Error('the tester left the prompt');
    };
    await expect(run(file(`\n  - {do: a, by: script, snippet: t.use}`), o)).rejects.toThrow('the tester left the prompt');
    const { readdirSync } = await import('node:fs');
    const dir = join(o.runsRoot, 't', readdirSync(join(o.runsRoot, 't'))[0]);
    expect(readRun(dir).at(-1)).toMatchObject({ kind: 'end', passed: false, aborted: 'the tester left the prompt' });
  });

  it('hides the values a step sent when a tool quotes them in an error', async () => {
    const summary = await run(
      file(`\n  - {do: type, by: script, snippet: t.leak, with: {selector: "#pw", value: HUNTER2, headers: {authorization: "Bearer SECRET1"}}}`),
      options(),
    );
    const step = readRun(summary.dir).find((e) => e.kind === 'step')!;
    expect(step.error).toBe('fill("[hidden]") on #pw failed; header [hidden]');
  });

  it('fails a step whose placeholder is not a saved name', async () => {
    const summary = await run(file(`\n  - {do: use, by: script, snippet: t.use, with: {url: "x?id={{patient-id}}"}}`), options());
    const step = readRun(summary.dir).find((e) => e.kind === 'step')!;
    expect(step.error).toBe('"{{patient-id}}" is not a saved name; use letters, digits, underscores and dots');
  });

  it('reads a login from the environment without saving it', async () => {
    calls.length = 0;
    process.env.ALICE_TEST_PASSWORD = 'hunter2-from-env';
    const o = options();
    const summary = await run(file(`\n  - {do: sign in, by: script, snippet: t.use, with: {password: "{{env.ALICE_TEST_PASSWORD}}"}, save: x}\n  - {do: leak, by: script, snippet: t.leak, with: {selector: "#pw", value: "{{env.ALICE_TEST_PASSWORD}}", headers: {authorization: none}}}`), o);
    expect(calls).toEqual(['use:{"password":"hunter2-from-env"}']);
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(join(summary.dir, 'run.jsonl'), 'utf8')).not.toContain('hunter2');
    delete process.env.ALICE_TEST_PASSWORD;
  });

  it('saves what a person types for later steps', async () => {
    calls.length = 0;
    const o = options([], {}, ['Front Desk', '']);
    const summary = await run(
      file(`\n  - {do: pick, by: person, ask: "Type the seat", save: seat}\n  - {do: use, by: script, snippet: t.use, with: {seat: "{{seat}}"}}\n  - {do: again, by: person, ask: "Type it", save: other}`),
      o,
    );
    expect(calls).toEqual(['use:{"seat":"Front Desk"}']);
    expect(o.asked[0]).toBe('  Type the seat: ');
    expect(summary.stoppedAt).toBe(3);
  });

  it('fails a step that uses a value nobody saved', async () => {
    const summary = await run(file(`\n  - {do: use, by: script, snippet: t.use, with: {id: "{{patient.id}}"}}`), options());
    const step = readRun(summary.dir).find((e) => e.kind === 'step')!;
    expect(step.error).toBe('no earlier step saved "patient.id"');
  });

  it('refuses a --from outside the step list', async () => {
    await expect(run(file(`\n  - {do: a, by: person}`), { ...options(), from: 2 })).rejects.toThrow('--from must be a step number from 1 to 1');
  });
});

describe('http.request', () => {
  const base = 'http://hero.test';
  const seen: Array<{ url: string; auth: string | null }> = [];
  beforeAll(() => {
    // A fake server, so the tests need no open port and no network.
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      seen.push({ url, auth: new Headers(init.headers).get('authorization') });
      return url.endsWith('/patient')
        ? new Response(JSON.stringify({ id: 42 }), { status: 200 })
        : new Response('nothing here', { status: 404 });
    });
  });
  afterAll(() => vi.unstubAllGlobals());

  it('saves the parsed answer for later steps and the response text as evidence', async () => {
    calls.length = 0;
    const summary = await run(
      file(`
  - {do: get, by: script, api: http.request, with: {url: "${base}/patient", headers: {authorization: "Bearer abc"}}, save: answer}
  - {do: use, by: script, snippet: t.use, with: {id: "{{answer.body.id}}"}}`),
      options(),
    );
    expect(summary.passed).toBe(true);
    expect(calls).toEqual(['use:{"id":42}']);
    const evidence = readFileSync(join(summary.dir, 'step-001.txt'), 'utf8');
    expect(evidence).toContain('status 200');
    expect(evidence.startsWith(`GET ${base}/patient`)).toBe(true);
    expect(evidence).not.toContain('abc');
    expect(seen[0].auth).toBe('Bearer abc');
  });

  it('fails on an unexpected status and still keeps the response as evidence', async () => {
    const summary = await run(file(`\n  - {do: get, by: script, api: http.request, with: {url: "${base}/missing"}}`), options());
    expect(summary.stoppedAt).toBe(1);
    expect(readFileSync(join(summary.dir, 'step-001.txt'), 'utf8')).toContain('nothing here');
  });
});

describe('LiveRun', () => {
  const live = (steps: string, answers: Answer[] = []) => {
    const o = options(answers);
    return new LiveRun(file(steps), { runsRoot: o.runsRoot, headed: false, session: o.session, ask: o.ask, print: o.print });
  };

  it('retries a failed step, keeps both tries in the log and passes on the last try', async () => {
    const run = live('  - { do: a, by: person }\n', ['no', 'yes']);
    expect((await run.runStep(1)).outcome).toBe('fail');
    const again = await run.runStep(1);
    expect(again).toMatchObject({ outcome: 'pass', attempt: 2 });
    const summary = await run.end();
    expect(summary).toMatchObject({ passed: true, counts: { pass: 1, fail: 0, 'not-sure': 0 } });
    expect(readRun(run.dir).filter((e) => e.kind === 'step').map((e) => e.outcome)).toEqual(['fail', 'pass']);
  });

  it('records a skipped step and leaves the run unpassed', async () => {
    const run = live('  - { do: a, by: script, snippet: t.use }\n  - { do: b, by: script, snippet: t.use }\n');
    await run.runStep(1);
    expect((await run.skip(2)).outcome).toBe('skip');
    expect(await run.end()).toMatchObject({ passed: false, skipped: [2] });
  });

  it('leaves the run unpassed while a step has not run, first or last', async () => {
    const steps = '  - { do: a, by: script, snippet: t.use }\n  - { do: b, by: script, snippet: t.use }\n';
    const one = live(steps);
    await one.runStep(1);
    expect((await one.end()).passed).toBe(false);
    const two = live(steps);
    await two.runStep(2);
    expect((await two.end()).passed).toBe(false);
  });

  it('runs two commands one after the other, in the order they arrived', async () => {
    const run = live('  - { do: a, by: script, snippet: t.use, with: { id: 1 } }\n  - { do: b, by: script, snippet: t.use, with: { id: 2 } }\n');
    calls.length = 0;
    await Promise.all([run.runStep(1), run.runStep(2)]);
    expect(calls).toEqual(['use:{"id":1}', 'use:{"id":2}']);
  });

  it('changes the doer and the values for a single try, and keeps the typed values out of the log', async () => {
    const run = live('  - { do: a, by: person, snippet: t.use, with: { id: 1, seat: x } }\n');
    calls.length = 0;
    const entry = await run.runStep(1, { by: 'script', with: { id: 9, password: 'typed-secret-1' } });
    expect(entry).toMatchObject({ planned: 'person', by: 'script', outcome: 'pass', changed: { by: 'script', with: ['id', 'password'] } });
    expect(calls).toEqual(['use:{"id":9,"password":"typed-secret-1"}']);
    expect(readFileSync(join(run.dir, 'run.jsonl'), 'utf8')).not.toContain('typed-secret-1');
  });

  it('refuses a command after the run has ended', async () => {
    const run = live('  - { do: a, by: script, snippet: t.use }\n');
    await run.runStep(1);
    await run.end();
    await expect(run.runStep(1)).rejects.toThrow('this run has ended');
  });
});

describe('a typed secret', () => {
  it('serves later steps from memory and stays out of the run log', async () => {
    calls.length = 0;
    const file = parseStepFile(
      `name: t
steps:
  - { do: Type the code from the email, by: person, ask: Verification code, save: emailed }
  - { do: Type the extension, by: person, ask: Extension on the phone, save: extension }
  - { do: "Use {{emailed}} for {{extension}}", by: script, snippet: t.use, with: { value: "{{emailed}}", seat: "{{extension}}" } }
`,
      'steps/secret.yaml',
    );
    const opts = options([], {}, ['493021', '1004']);
    const summary = await run(file, opts);
    expect(summary.passed).toBe(true);
    expect(calls).toContain('use:{"value":"493021","seat":"1004"}');
    const log = readFileSync(join(summary.dir, 'run.jsonl'), 'utf8');
    expect(log).not.toContain('493021');
    expect(log).toContain('"hidden":true');
    expect(log).toContain('Use [hidden] for 1004');
    expect(opts.lines.join('\n')).not.toContain('493021');
  });
});
