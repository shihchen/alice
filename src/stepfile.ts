import { readFileSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import { parse } from 'yaml';
import { DOERS, type Doer, type Step, type StepFile } from './types.js';

export class StepFileError extends Error {
  constructor(public readonly path: string, public readonly problems: string[]) {
    super(`${path} has ${problems.length} problem(s):\n` + problems.map((p) => `  - ${p}`).join('\n'));
  }
}

const STEP_KEYS = new Set(['do', 'by', 'snippet', 'api', 'security', 'with', 'then', 'say', 'expect', 'save', 'why', 'ask']);

export function loadStepFile(path: string): StepFile {
  return parseStepFile(readFileSync(path, 'utf8'), path);
}

export function parseStepFile(text: string, path: string): StepFile {
  const problems: string[] = [];
  let raw: any;
  try {
    raw = parse(text);
  } catch (e) {
    throw new StepFileError(path, [`the YAML does not parse: ${(e as Error).message}`]);
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new StepFileError(path, ['the file must hold a name and a list of steps']);
  }

  if (typeof raw.name !== 'string' || raw.name.trim() === '') problems.push('"name" is missing');

  const needs: Record<string, string> = {};
  if (raw.needs !== undefined) {
    if (raw.needs === null || typeof raw.needs !== 'object' || Array.isArray(raw.needs)) {
      problems.push('"needs" must be a list of key: value lines');
    } else {
      for (const [k, v] of Object.entries(raw.needs)) needs[k] = String(v);
    }
  }

  let covers: string[] = [];
  if (raw.covers !== undefined) {
    if (!Array.isArray(raw.covers)) problems.push('"covers" must be a list of registry row ids');
    else covers = raw.covers.map(String);
  }

  let tags: string[] = [];
  if (raw.tags !== undefined) {
    if (!Array.isArray(raw.tags)) problems.push('"tags" must be a list of words, such as [phone, security]');
    else tags = [...new Set(raw.tags.map((t: unknown) => String(t).trim().toLowerCase()).filter((t: string) => t !== ''))] as string[];
    for (const t of tags) if (/\s/.test(t)) problems.push(`the tag "${t}" holds a space; write it with a dash`);
  }

  let tools: string[] = [];
  if (raw.tools !== undefined) {
    if (!Array.isArray(raw.tools)) problems.push('"tools" must be a list of step tool names, such as [network]');
    else tools = raw.tools.map(String);
  }

  const steps: Step[] = [];
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
    problems.push('"steps" must list at least one step');
  } else {
    raw.steps.forEach((s: any, i: number) => {
      const step = readStep(s, i + 1, problems);
      if (step) steps.push(step);
    });
  }

  if (problems.length > 0) throw new StepFileError(path, problems);
  return { name: raw.name, slug: basename(path, extname(path)), path: resolve(path), needs, covers, tags, tools, steps };
}

export function whoIsNeeded(file: StepFile): string[] {
  const person = file.steps.map((s, i) => ({ s, n: i + 1 })).filter(({ s }) => s.by === 'person');
  const explorer = file.steps.map((s, i) => ({ s, n: i + 1 })).filter(({ s }) => s.by === 'explorer');
  if (person.length === 0 && explorer.length === 0) {
    return ['A script does every step, so this test suits automation. Watch it with --step or --slow.'];
  }
  const lines: string[] = [];
  if (person.length > 0) {
    lines.push(`A person does ${person.length} of ${file.steps.length} steps, so this test cannot run unattended:`);
    for (const { s, n } of person) lines.push(`  step ${n}: ${s.why ?? 'no reason written; add "why:" to the step'}`);
  }
  if (explorer.length > 0) {
    lines.push(`The Explorer does ${explorer.length} step(s) that have no snippet yet: ${explorer.map(({ n }) => n).join(', ')}.`);
  }
  return lines;
}

// A value pasted into a command could change the command, so a value travels as an environment variable.
export function pastedValue(snippet: unknown, args: Record<string, unknown> | undefined): string | undefined {
  if (snippet !== 'shell.run' || !JSON.stringify(args?.command ?? '').includes('{{')) return undefined;
  return 'puts a {{name}} inside "command"; write env: { NAME: "{{name}}" } under "with" and read "$NAME" in the command';
}

function readStep(s: any, n: number, problems: string[]): Step | undefined {
  const at = `step ${n}`;
  if (s === null || typeof s !== 'object' || Array.isArray(s)) {
    problems.push(`${at} must have a "do" sentence and a "by" doer`);
    return undefined;
  }
  const before = problems.length;

  for (const key of Object.keys(s)) {
    if (!STEP_KEYS.has(key)) problems.push(`${at} has an unknown key "${key}"`);
  }
  if (typeof s.do !== 'string' || s.do.trim() === '') problems.push(`${at} has no "do" sentence`);
  if (!isDoer(s.by)) problems.push(`${at} needs "by" set to script, person or explorer`);

  if ([s.snippet, s.api, s.security].filter((v) => v !== undefined).length > 1) problems.push(`${at} names more than one of "snippet", "api" and "security"; keep one`);
  if (s.security !== undefined && (typeof s.security !== 'string' || s.security === '')) problems.push(`${at} needs "security" as the name of a check, such as no-token`);
  const snippet = typeof s.security === 'string' && s.security !== '' ? `security.${s.security}` : (s.snippet ?? s.api);
  if (s.by === 'script' && typeof snippet !== 'string') problems.push(`${at} is a script step and names no snippet`);
  if (snippet !== undefined && typeof snippet !== 'string') problems.push(`${at} has a snippet name that is not text`);
  if (snippet === '') problems.push(`${at} has an empty snippet name`);

  if (s.with !== undefined && (s.with === null || typeof s.with !== 'object' || Array.isArray(s.with))) {
    problems.push(`${at} needs "with" as key: value lines`);
  }

  const pasted = pastedValue(snippet, s.with);
  if (pasted) problems.push(`${at} ${pasted}`);

  let then: Doer[] | undefined;
  if (s.then !== undefined) {
    const list = Array.isArray(s.then) ? s.then : [s.then];
    if (!list.every(isDoer)) problems.push(`${at} needs "then" as a list of script, person or explorer`);
    else then = list;
    if (list.includes('script') && s.by !== 'script') problems.push(`${at} falls back to script, so script must be the first doer`);
  }

  for (const key of ['say', 'save', 'why', 'ask'] as const) {
    if (s[key] !== undefined && typeof s[key] !== 'string') problems.push(`${at} needs "${key}" as text`);
  }
  // A person step asks "expect" as a question; a script step reads "expect" as checks on the answer.
  const checks = s.expect !== null && typeof s.expect === 'object' && !Array.isArray(s.expect);
  if (s.expect !== undefined && typeof s.expect !== 'string' && !checks) problems.push(`${at} needs "expect" as a question, or as checks such as { status: 200 }`);
  if (checks && s.by !== 'script') problems.push(`${at} lists checks under "expect", which needs "by: script"`);
  if (typeof s.save === 'string' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(s.save)) {
    problems.push(`${at} saves under "${s.save}"; use letters, digits and underscores`);
  }
  if (typeof s.ask === 'string' && (s.by !== 'person' || typeof s.save !== 'string')) {
    problems.push(`${at} uses "ask", which needs "by: person" and a "save" name for the typed answer`);
  }
  if (s.save === 'target') problems.push(`${at} saves under "target", which names the run's targets`);
  if (s.save === 'env') problems.push(`${at} saves under "env", which names the machine's environment`);
  if (typeof s.do === 'string' && /\{\{\s*env\./.test(s.do)) problems.push(`${at} shows an environment value in its "do" sentence, which the run log would keep`);

  if (problems.length > before) return undefined;
  return { do: s.do, by: s.by, snippet, with: s.with, then, say: s.say, expect: s.expect, save: s.save, why: s.why, ask: s.ask };
}

function isDoer(v: unknown): v is Doer {
  return typeof v === 'string' && (DOERS as readonly string[]).includes(v);
}
