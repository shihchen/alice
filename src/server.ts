import { randomBytes, randomInt } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';
import { briefing } from './briefing.js';
import { latestRunDir, readRun } from './runlog.js';
import { LiveRun, type StepChange } from './runner.js';
import type { Call } from './session.js';
import type { Settings } from './settings.js';
import { findSnippet, listSnippets } from './snippets/registry.js';
import { loadStepFile, whoIsNeeded } from './stepfile.js';
import { isSecretName } from './redact.js';
import { cleanTargets, DEVICE_KINDS, isLive, lastTargets, listDevices, rememberTargets, targetProblems, targetVars, type Targets } from './targets.js';
import { listTools } from './tools/registry.js';
import type { Answer, Ask, Doer, StepFile } from './types.js';
import { DOERS } from './types.js';

export interface ServeOptions {
  stepsDir: string;
  runsRoot: string;
  headed: boolean;
  settings: Settings;
  port: number;
  host: string;
  print?: (line: string) => void;
}

class Refused extends Error {
  constructor(public readonly status: number, message: string, public readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

// The run page answers a person step; an answer that arrives with the Run click is used at once.
class WebAsk implements Ask {
  pending: { kind: 'choice' | 'text' | 'enter'; prompt: string; resolve: (v: string) => void; reject: (e: Error) => void } | undefined;
  preset: string | undefined;
  constructor(private readonly changed: () => void) {}

  private wait(kind: 'choice' | 'text' | 'enter', prompt: string): Promise<string> {
    if (this.preset !== undefined) {
      const v = this.preset;
      this.preset = undefined;
      return Promise.resolve(v);
    }
    return new Promise<string>((resolve, reject) => {
      this.pending = { kind, prompt: prompt.trim(), resolve, reject };
      this.changed();
    });
  }

  async enter(prompt: string): Promise<void> {
    await this.wait('enter', prompt);
  }
  text(prompt: string): Promise<string> {
    return this.wait('text', prompt);
  }
  async choice(prompt: string): Promise<Answer> {
    return (await this.wait('choice', prompt)) as Answer;
  }

  answer(value: string): void {
    const p = this.pending;
    if (!p) throw new Refused(409, 'no step waits for an answer');
    if (p.kind === 'choice' && !['yes', 'no', 'not sure'].includes(value)) throw new Refused(400, 'the answer must be yes, no or not sure');
    this.pending = undefined;
    p.resolve(value);
  }

  leave(): void {
    const p = this.pending;
    this.pending = undefined;
    this.preset = undefined;
    p?.reject(new Error('the tester left the prompt'));
  }
}

interface Active {
  rel: string;
  file: StepFile;
  live: LiveRun;
  ask: WebAsk;
  targets: Targets;
  auto: number | undefined;
  lines: string[];
  // Steps that a click has sent and the run has not finished; a second click meets a refusal while one is here.
  waiting: number;
  // Where "Add to step file" put new steps, so the run's step numbers still find their step on disk.
  added: Array<{ after: number; count: number }>;
}

export function startServer(opts: ServeOptions): Promise<Server> {
  const webDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
  const stepsRoot = resolve(opts.stepsDir);
  const runsRoot = resolve(opts.runsRoot);
  const streams = new Set<ServerResponse>();
  let active: Active | undefined;

  const lan = opts.host !== '127.0.0.1';
  const passes = new Set<string>();
  let code = '';
  let failures = 0;
  // Each code lets one machine in; the next machine gets the next code.
  const newCode = (): void => {
    code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    opts.print?.(`Code for the next machine: ${code}`);
  };
  if (lan) newCode();

  const changed = (): void => {
    for (const s of streams) s.write('data: changed\n\n');
  };

  const fileAt = (rel: unknown): { rel: string; path: string } => {
    if (typeof rel !== 'string' || !/\.ya?ml$/.test(rel)) throw new Refused(400, 'name a step file');
    const path = resolve(stepsRoot, rel);
    if (!path.startsWith(stepsRoot + sep) || !existsSync(path)) throw new Refused(404, `no step file ${rel} in ${opts.stepsDir}`);
    return { rel: relative(stepsRoot, path), path };
  };

  const stepFiles = (dir = stepsRoot): string[] =>
    readdirSync(dir)
      .sort()
      .flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return stepFiles(path);
        return /\.ya?ml$/.test(name) ? [relative(stepsRoot, path)] : [];
      });

  const library = () =>
    stepFiles().map((rel) => {
      try {
        const file = loadStepFile(join(stepsRoot, rel));
        const count = (by: string) => file.steps.filter((s) => s.by === by).length;
        const last = latestRunDir(runsRoot, file.slug, file.path);
        const log = last ? readRun(last) : [];
        const end = log.find((e) => e.kind === 'end');
        const start = log.find((e) => e.kind === 'start');
        const seconds = end && start ? Math.round((Date.parse(end.at) - Date.parse(start.at)) / 1000) : undefined;
        return {
          rel, name: file.name, needs: file.needs, covers: file.covers, tags: file.tags, steps: file.steps.length,
          script: count('script'), person: count('person'), explorer: count('explorer'),
          last: !last ? 'never run' : !end ? 'last run did not finish' : end.passed ? 'passed' : 'did not pass',
          lastAt: end?.at ?? start?.at, seconds, running: active?.rel === rel && !active.live.summary,
        };
      } catch (e) {
        return { rel, name: rel, problem: (e as Error).message };
      }
    });

  const stateOf = (rel: string, path: string) => {
    const file = loadStepFile(path);
    const mine = active?.rel === rel ? active : undefined;
    const dir = mine?.live.dir ?? latestRunDir(runsRoot, file.slug, file.path);
    const log = dir ? readRun(dir) : [];
    const shown = opts.settings.tools ?? listTools().map((t) => t.name);
    return {
      rel,
      file: {
        name: file.name, needs: file.needs, covers: file.covers, tags: file.tags, tools: file.tools,
        steps: (mine?.file ?? file).steps.map((s, i) => ({ n: i + 1, ...s, missing: s.snippet !== undefined && !findSnippet(s.snippet) })),
        who: whoIsNeeded(file),
      },
      tools: listTools().filter((t) => shown.includes(t.name)).map((t) => ({ name: t.name, label: t.label, about: t.about, kind: t.kind })),
      doers: DOERS,
      checks: CALL_CHECKS.filter((c) => listSnippets().some((sn) => sn.name === `security.${c}`)),
      deviceKinds: DEVICE_KINDS,
      liveTenants: opts.settings.liveTenants,
      targets: mine?.targets ?? (log.find((e) => e.kind === 'start')?.targets as Targets | undefined) ?? lastTargets(file.path) ?? cleanTargets({}),
      dir: dir ? relative(runsRoot, dir) : undefined,
      entries: log.filter((e) => e.kind === 'step' || e.kind === 'tool'),
      end: log.find((e) => e.kind === 'end'),
      live: mine !== undefined && !mine.live.summary,
      running: mine?.live.running,
      auto: mine?.auto,
      pending: mine?.ask.pending ? { kind: mine.ask.pending.kind, prompt: mine.ask.pending.prompt, n: mine.live.running } : undefined,
      switches: mine ? Object.fromEntries([...mine.live.switches].map(([k, v]) => [k, { run: v.run, steps: [...v.steps] }])) : {},
      lines: mine?.lines.slice(-30) ?? [],
      other: active && active.rel !== rel && !active.live.summary ? { rel: active.rel, name: active.file.name } : undefined,
    };
  };

  // The run page numbers steps as the run loaded them; steps added to the file since then shift the later ones on disk.
  const onDisk = (rel: string, n: number): number =>
    n + (active?.rel === rel ? active.added.filter((x) => x.after < n).reduce((sum, x) => sum + x.count, 0) : 0);

  const need = (): Active => {
    if (!active || active.live.summary) throw new Refused(409, 'no run is open; press Start run first');
    return active;
  };

  const stepNumber = (a: Active, n: unknown): number => {
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > a.file.steps.length) throw new Refused(400, `the step file has no step ${n}`);
    return n as number;
  };

  const changeOf = (body: any): StepChange | undefined => {
    const change: StepChange = {};
    if (body.by !== undefined) {
      if (!(DOERS as readonly string[]).includes(body.by)) throw new Refused(400, 'the doer must be script, person or explorer');
      change.by = body.by as Doer;
    }
    if (body.with !== undefined) {
      if (body.with === null || typeof body.with !== 'object' || Array.isArray(body.with)) throw new Refused(400, '"with" must be key: value lines');
      change.with = body.with;
    }
    return change.by === undefined && change.with === undefined ? undefined : change;
  };

  // A paired machine can make an API step call any alice on this machine, so no run page takes a new command from anyone.
  const keepCommand = (change: StepChange | undefined, snippet: string | undefined): void => {
    if (change?.with && snippet === 'shell.run') throw new Refused(403, 'the run page never changes the values of a shell.run step; edit the step file');
  };

  const auto = async (a: Active, to: number): Promise<void> => {
    a.auto = to;
    changed();
    try {
      for (let n = 1; n <= to && a.auto !== undefined && !a.live.summary; n++) {
        const before = a.live.last.get(n)?.outcome;
        // A step that the tester skipped stays skipped.
        if (before === 'pass' || before === 'skip') continue;
        const entry = await a.live.runStep(n);
        // Later steps build on this one, so the row of steps stops here.
        if (entry.outcome === 'fail') break;
      }
    } finally {
      a.auto = undefined;
      changed();
    }
  };

  const post: Record<string, (body: any) => Promise<unknown> | unknown> = {
    async start(body) {
      if (active && !active.live.summary) throw new Refused(409, `the run of "${active.file.name}" is still open; end that run first`);
      const { rel, path } = fileAt(body.file);
      const file = loadStepFile(path);
      const targets = cleanTargets(body.targets);
      const problems = targetProblems(file, targets, opts.settings);
      const missing = file.steps.filter((s) => s.snippet !== undefined && !findSnippet(s.snippet)).map((s) => s.snippet);
      if (missing.length > 0) problems.push(`no snippet is named ${[...new Set(missing)].join(', ')}`);
      if (problems.length > 0) throw new Refused(400, problems.join('; '));
      const live = isLive(targets, opts.settings, file);
      if (live && body.confirmLive !== true) throw new Refused(409, isLive(targets, opts.settings) ? 'this target is a live tenant' : 'the step file names a live tenant', { needsLiveConfirm: true });
      rememberTargets(file.path, targets);
      const ask = new WebAsk(changed);
      const lines: string[] = [];
      const run = new LiveRun(file, {
        runsRoot, headed: opts.headed, fresh: body.fresh === true, ask, record: opts.settings.network,
        print: (line) => void lines.push(line),
        vars: { target: targetVars(targets, live) },
        start: { from: 1, mode: 'page', targets, live },
      });
      run.on(changed);
      active = { rel, file, live: run, ask, targets, auto: undefined, lines, waiting: 0, added: [] };
      return { dir: relative(runsRoot, run.dir) };
    },
    step(body) {
      const a = need();
      const n = stepNumber(a, body.n);
      const change = changeOf(body);
      keepCommand(change, a.file.steps[n - 1].snippet);
      // A double click must never run a step twice: a second call or a second API create would act on the tenant.
      if (a.live.running !== undefined || a.auto !== undefined || a.waiting > 0) throw new Refused(409, 'another step is running');
      a.waiting++;
      if (body.action === 'skip') return void a.live.skip(n).catch(() => undefined).finally(() => a.waiting--);
      const answer = body.answer ?? body.text;
      if (answer !== undefined) a.ask.preset = String(answer);
      void a.live.runStep(n, change).catch(() => undefined).finally(() => {
        a.ask.preset = undefined;
        a.waiting--;
      });
    },
    'run-to'(body) {
      const a = need();
      if (a.auto !== undefined || a.live.running !== undefined || a.waiting > 0) throw new Refused(409, 'steps are already running');
      void auto(a, stepNumber(a, body.n)).catch(() => undefined);
    },
    stop() {
      need().auto = undefined;
    },
    answer(body) {
      const a = need();
      // The answer names its step, so a second click on Yes never answers the step that asks next.
      if (body.n !== a.live.running) throw new Refused(409, `step ${body.n} does not wait for an answer`);
      a.ask.answer(String(body.answer ?? body.text ?? ''));
    },
    async tool(body) {
      const a = need();
      return a.live.useTool(String(body.tool), stepNumber(a, body.n), body.input ?? {}).catch((e: Error) => {
        throw new Refused(400, e.message);
      });
    },
    switch(body) {
      const a = need();
      a.live.setSwitch(String(body.tool), body.on === true, body.n === undefined ? undefined : stepNumber(a, body.n));
    },
    async end() {
      const a = need();
      a.auto = undefined;
      a.ask.leave();
      return a.live.end();
    },
    'save-step'(body) {
      const { rel, path } = fileAt(body.file);
      const doc = parseDocument(readFileSync(path, 'utf8'));
      const file = loadStepFile(path);
      if (!Number.isInteger(body.n) || body.n < 1) throw new Refused(400, `the step file has no step ${body.n}`);
      const n = onDisk(rel, body.n as number);
      if (n > file.steps.length) throw new Refused(400, `the step file has no step ${body.n}`);
      const change = changeOf(body);
      if (!change) throw new Refused(400, 'nothing to save');
      keepCommand(change, file.steps[n - 1].snippet);
      if (change.by) doc.setIn(['steps', n - 1, 'by'], change.by);
      const typedSecrets = Object.entries(change.with ?? {}).filter(([k, v]) => isSecretName(k) && typeof v === 'string' && v !== '' && !v.includes('{{')).map(([k]) => k);
      if (typedSecrets.length > 0) throw new Refused(400, `alice writes no typed value for ${typedSecrets.join(', ')} into a step file; write {{env.NAME}} there and set NAME in the terminal`);
      if (change.with) doc.setIn(['steps', n - 1, 'with'], doc.createNode(change.with));
      const text = doc.toString({ lineWidth: 0 });
      writeFileSync(`${path}.tmp`, text);
      // The changed file must still load before it replaces the step file.
      try {
        loadStepFile(`${path}.tmp`);
      } catch (e) {
        throw new Refused(400, (e as Error).message);
      } finally {
        rmSync(`${path}.tmp`, { force: true });
      }
      writeFileSync(path, text);
      return { saved: true };
    },
  };

  const CALL_CHECKS = ['no-token', 'other-user', 'other-tenant', 'headers', 'plain-http', 'cookie-flags'];

  // Values that this run saved or was pointed at become {{names}}, so the new step runs on another tenant and another day.
  const named = (text: string, vars: Record<string, unknown>): string => {
    const pairs: Array<[string, string]> = [];
    const walk = (value: unknown, path: string): void => {
      if ((typeof value === 'string' || typeof value === 'number') && String(value).length >= 4) pairs.push([String(value), path]);
      else if (value !== null && typeof value === 'object' && !Array.isArray(value)) for (const [k, v] of Object.entries(value)) walk(v, path === '' ? k : `${path}.${k}`);
    };
    walk(vars, '');
    if (pairs.length === 0) return text;
    pairs.sort((a, b) => b[0].length - a[0].length);
    const byValue = new Map(pairs.reverse());
    const pattern = new RegExp([...byValue.keys()].sort((a, b) => b.length - a.length).map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
    return text.replace(pattern, (hit) => `{{${byValue.get(hit)}}}`);
  };

  post['make-step'] = (body: any) => {
    const { rel, path } = fileAt(body.file);
    const file = loadStepFile(path);
    const n = body.n as number;
    const mine = active?.rel === rel ? active : undefined;
    if (!Number.isInteger(n) || n < 1 || n > (mine?.file ?? file).steps.length) throw new Refused(400, `the step file has no step ${n}`);
    const dir = mine?.live.dir ?? latestRunDir(runsRoot, file.slug, file.path);
    const capture = typeof body.capture === 'string' ? basename(body.capture) : '';
    if (!dir || !capture.endsWith('.network.json') || !existsSync(join(dir, capture))) throw new Refused(404, 'no such capture');
    const call = (JSON.parse(readFileSync(join(dir, capture), 'utf8')) as Call[])[body.index as number];
    if (!call) throw new Refused(404, 'the capture has no such call');
    const start = readRun(dir).find((e) => e.kind === 'start');
    const vars: Record<string, unknown> = { ...(mine?.live.vars ?? {}) };
    if (!vars.target && start?.targets) vars.target = targetVars(start.targets as Targets);
    const { live: _live, ...target } = (vars.target ?? {}) as Record<string, unknown>;
    const names = { ...vars, target };

    const url = named(call.url, names);
    const where = new URL(call.url).pathname;
    let sentBody: unknown;
    if (call.requestBody !== undefined) {
      const text = named(call.requestBody, names);
      try {
        sentBody = JSON.parse(text);
      } catch {
        sentBody = text;
      }
    }
    const request: Record<string, unknown> = { url, ...(call.method === 'GET' ? {} : { method: call.method }), ...(sentBody === undefined ? {} : { body: sentBody }) };
    const type = call.requestHeaders['content-type'];
    if (typeof sentBody === 'string' && type) request.headers = { 'content-type': type };
    const auth = `window ${call.window}`;
    const steps: Array<Record<string, unknown>> = [];
    if (body.api === true) {
      steps.push({ do: `${call.method} ${where} answers ${call.status ?? 200}`, by: 'script', api: 'http.request', with: { ...request, auth }, expect: { status: call.status ?? 200 } });
    }
    const made: Record<string, () => Record<string, unknown>> = {
      'no-token': () => ({ do: `${call.method} ${where} refuses a caller with no sign-in`, by: 'script', security: 'no-token', with: request }),
      'other-user': () => ({ do: `${call.method} ${where} refuses the user of the window "outsider"`, by: 'script', security: 'other-user', with: { ...request, as: 'outsider' } }),
      'other-tenant': () => ({ do: `${call.method} ${where} refuses a call that names another tenant`, by: 'script', security: 'other-tenant', with: { ...request, auth, otherTenant: 'NAME-ANOTHER-TENANT' } }),
      headers: () => ({ do: `${where} answers with the security headers`, by: 'script', security: 'headers', with: { url, auth } }),
      'plain-http': () => ({ do: `${where} refuses plain http`, by: 'script', security: 'plain-http', with: { url } }),
      'cookie-flags': () => ({ do: `The cookies for ${where} carry Secure, HttpOnly and SameSite`, by: 'script', security: 'cookie-flags', with: { url, as: call.window } }),
    };
    for (const check of Array.isArray(body.checks) ? body.checks : []) {
      if (!made[check]) throw new Refused(400, `no check "${check}" can be made from a call`);
      steps.push(made[check]());
    }
    if (steps.length === 0) throw new Refused(400, 'tick the API step or at least one check');

    const doc = parseDocument(readFileSync(path, 'utf8'));
    const list = doc.get('steps') as { items: unknown[] };
    const earlier = mine ? mine.added.filter((x) => x.after === n).reduce((sum, x) => sum + x.count, 0) : 0;
    list.items.splice(onDisk(rel, n) + earlier, 0, ...steps.map((s) => doc.createNode(s)));
    const text = doc.toString({ lineWidth: 0 });
    writeFileSync(`${path}.tmp`, text);
    try {
      loadStepFile(`${path}.tmp`);
    } catch (e) {
      throw new Refused(400, (e as Error).message);
    } finally {
      rmSync(`${path}.tmp`, { force: true });
    }
    writeFileSync(path, text);
    mine?.added.push({ after: n, count: steps.length });
    return { added: steps.length, after: n, hidden: JSON.stringify(request).includes('[hidden]') };
  };

  const send = (res: ServerResponse, status: number, body: unknown, type = 'application/json'): void => {
    const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(data);
  };

  const readBody = (req: IncomingMessage): Promise<any> =>
    new Promise((resolveBody, reject) => {
      let text = '';
      req.on('data', (chunk) => {
        text += chunk;
        if (text.length > 1_000_000) reject(new Refused(413, 'the request is too large'));
      });
      req.on('end', () => {
        try {
          resolveBody(text === '' ? {} : JSON.parse(text));
        } catch {
          reject(new Refused(400, 'the request is not JSON'));
        }
      });
    });

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const host = req.headers.host ?? '';
    // A web page elsewhere must never drive the test browser, so the page's own address is the only caller.
    const own = [`localhost:${opts.port}`, `127.0.0.1:${opts.port}`];
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
    if (!lan && !own.includes(host)) throw new Refused(403, 'open the run page at its own address');
    if (lan && local && !own.includes(host)) throw new Refused(403, 'open the run page at its own address');
    const url = new URL(req.url ?? '/', `http://${host}`);
    const path = url.pathname;

    if (lan && !local) {
      const cookie = /(?:^|;\s*)alice=([A-Za-z0-9_-]+)/.exec(req.headers.cookie ?? '')?.[1];
      if (!cookie || !passes.has(cookie)) {
        const typed = url.searchParams.get('code');
        if (req.method === 'GET' && typed !== null && typed === code && failures < 5) {
          const pass = randomBytes(24).toString('base64url');
          passes.add(pass);
          newCode();
          res.writeHead(302, { location: '/', 'set-cookie': `alice=${pass}; HttpOnly; SameSite=Strict; Path=/` });
          return void res.end();
        }
        if (typed !== null && ++failures >= 5) opts.print?.('Five wrong codes arrived; restart alice serve --lan to let another machine in.');
        return send(res, 401, `<!doctype html><meta name="viewport" content="width=device-width"><title>alice</title><body style="font:16px system-ui;max-width:420px;margin:15vh auto;padding:0 16px"><h1>alice</h1><p>Type the code that alice prints in its terminal.</p><form><input name="code" inputmode="numeric" autofocus style="font:inherit;padding:6px"> <button style="font:inherit;padding:6px 14px">Open</button></form></body>`, 'text/html; charset=utf-8');
      }
    }

    if (req.method === 'POST') {
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== `http://${host}`) throw new Refused(403, 'this request came from another site');
      if (!(req.headers['content-type'] ?? '').startsWith('application/json')) throw new Refused(415, 'send JSON');
      const action = post[path.replace(/^\/api\//, '')];
      if (!path.startsWith('/api/') || !action) throw new Refused(404, `no action ${path}`);
      const out = await action(await readBody(req));
      changed();
      return send(res, 200, out ?? { ok: true });
    }
    if (req.method !== 'GET') throw new Refused(405, 'use GET or POST');

    if (path === '/' || path === '/run') return send(res, 200, readFileSync(join(webDir, path === '/' ? 'library.html' : 'run.html')), 'text/html; charset=utf-8');
    if (path === '/app.js') return send(res, 200, readFileSync(join(webDir, 'app.js')), 'text/javascript; charset=utf-8');
    if (path === '/app.css') return send(res, 200, readFileSync(join(webDir, 'app.css')), 'text/css; charset=utf-8');
    if (path === '/api/library') return send(res, 200, { steps: opts.stepsDir, files: library() });
    if (path === '/api/state') {
      const { rel, path: file } = fileAt(url.searchParams.get('file'));
      return send(res, 200, stateOf(rel, file));
    }
    if (path === '/api/briefing') {
      const { rel, path: at } = fileAt(url.searchParams.get('file'));
      // An open run keeps the steps it loaded, so its results pair with those steps even after "Add to step file".
      const file = active?.rel === rel ? active.file : loadStepFile(at);
      const dir = (active?.rel === rel ? active.live.dir : undefined) ?? latestRunDir(runsRoot, file.slug, file.path);
      return send(res, 200, { text: briefing(file, dir ? readRun(dir) : []) });
    }
    if (path === '/api/devices') return send(res, 200, await listDevices());
    if (path === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write('data: hello\n\n');
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return;
    }
    if (path === '/evidence') {
      const dir = resolve(runsRoot, url.searchParams.get('dir') ?? '');
      const name = url.searchParams.get('name') ?? '';
      const file = join(dir, basename(name));
      if (!dir.startsWith(runsRoot + sep) || name !== basename(name) || !existsSync(file)) throw new Refused(404, 'no such evidence file');
      const type = name.endsWith('.png') ? 'image/png' : name.endsWith('.json') ? 'application/json' : 'text/plain; charset=utf-8';
      return send(res, 200, readFileSync(file), type);
    }
    throw new Refused(404, `no page ${path}`);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((e: Error) => {
      const status = e instanceof Refused ? e.status : 500;
      if (!res.headersSent) send(res, status, { error: e.message, ...(e instanceof Refused ? e.extra : {}) });
      else res.end();
    });
  });
  const keepAlive = setInterval(() => {
    for (const s of streams) s.write(': still here\n\n');
  }, 25_000);
  server.on('close', () => {
    clearInterval(keepAlive);
    void active?.live.end({ aborted: 'the alice server stopped' }).catch(() => undefined);
  });
  return new Promise((ready, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host, () => ready(server));
  });
}
