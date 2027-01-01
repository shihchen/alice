import { isSecretName } from './redact.js';
import type { Settings } from './settings.js';
import type { StepFile } from './types.js';

const CURVE_HOST = /[a-z0-9.-]+\.(?:cdhero|cdapps)\.net/i;
const DEVICE_IDS: Array<[RegExp, string]> = [
  [/\bemulator-\d{4}\b/, 'an emulator number'],
  [/\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}\b/, 'an iPhone id'],
  [/\b[0-9A-Fa-f]{8}-(?:[0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}\b/, 'a Simulator id'],
];
// A setting such as refreshTokenExpiration names a token and holds a word such as "sliding", which is no secret.
const SETTING = /(expiration|lifetime|reuse|usage|type|mode)$/i;
const PLACEHOLDER = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)[A-Za-z0-9_.]*\s*\}\}/g;

function texts(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) texts(v, out);
  else if (value !== null && typeof value === 'object') for (const v of Object.values(value)) texts(v, out);
  return out;
}

function secretValues(value: unknown, out: string[] = []): string[] {
  if (value === null || typeof value !== 'object') return out;
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string' && isSecretName(k) && !(SETTING.test(k) && !/secret|password/i.test(k)) && v.trim() !== '' && !v.includes('{{')) out.push(k);
    else secretValues(v, out);
  }
  return out;
}

// The rules of a step file that need no judgment, beyond what the parser refuses.
export function strictProblems(file: StepFile, settings: Settings): string[] {
  const problems: string[] = [];
  if (file.tags.length === 0) problems.push('"tags" is missing; a step file needs at least one tag for the library');

  const tenants = [...new Set([...settings.liveTenants, ...settings.refusedTenants])];
  const headline = [file.name, ...file.tags];
  const saved = new Set<string>(['target', 'env']);
  let security = false;

  const scan = (where: string, words: string[]) => {
    for (const text of words) {
      const host = CURVE_HOST.exec(text);
      if (host) problems.push(`${where} names the address ${host[0]}; read the address from {{target.heroUrl}}, {{target.suntoryUrl}} or {{target.ssoUrl}}`);
      for (const t of tenants) {
        if (new RegExp(`\\b${t}\\b`, 'i').test(text)) problems.push(`${where} names the tenant ${t}; write {{target.tenant}}`);
      }
      for (const [pattern, what] of DEVICE_IDS) {
        if (pattern.test(text)) problems.push(`${where} holds ${what}; write {{target.phone1.id}}`);
      }
    }
  };
  scan('the header', headline);

  file.steps.forEach((step, i) => {
    const at = `step ${i + 1}`;
    const words = texts([step.do, step.say, step.expect, step.why, step.ask, step.with]);
    scan(at, words);
    if (step.by === 'person' && (step.why ?? '').trim() === '') problems.push(`${at} is a person step with no "why"`);
    if (step.snippet?.startsWith('security.')) security = true;
    if (step.with && String((step.with as Record<string, unknown>).live ?? '') === 'allowed') {
      problems.push(`${at} says "live: allowed"; a step file from a writer stays on a sandbox, and only the tester adds that line`);
    }
    for (const key of secretValues(step.with)) problems.push(`${at} holds a written value for "${key}"; read the value from {{env.NAME}} or from a saved value`);
    for (const text of words) {
      for (const [, name] of text.matchAll(PLACEHOLDER)) {
        if (!saved.has(name)) problems.push(`${at} reads {{${name}}}, and no earlier step saves "${name}"`);
      }
    }
    if (step.save) saved.add(step.save);
  });

  if (security && !file.tags.includes('sandbox-only')) problems.push('the file holds a security step and lacks the tag sandbox-only');
  return [...new Set(problems)];
}
