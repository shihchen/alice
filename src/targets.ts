import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { aliceHome, type Settings } from './settings.js';
import type { StepFile } from './types.js';

export interface Device {
  name: string;
  kind: string;
  id: string;
}

export interface Targets {
  tenant?: string;
  heroUrl?: string;
  suntoryUrl?: string;
  ssoUrl?: string;
  devices: Device[];
  extra: Record<string, string>;
}

export const DEVICE_KINDS = ['Android emulator', 'real Android', 'iOS Simulator', 'real iPhone', 'other'] as const;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED = new Set(['tenant', 'heroUrl', 'suntoryUrl', 'ssoUrl', 'live']);

export function addressesOf(tenant: string): { heroUrl: string; suntoryUrl: string; ssoUrl: string } {
  return {
    ssoUrl: `https://sso.${tenant}.cdhero.net`,
    heroUrl: `https://${tenant}us0.hero.${tenant}.cdhero.net/`,
    suntoryUrl: `https://suntory.${tenant}.cdapps.net/${tenant}us0/`,
  };
}

export function cleanTargets(raw: any): Targets {
  const text = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);
  const tenant = text(raw?.tenant)?.toLowerCase();
  const built = tenant ? addressesOf(tenant) : undefined;
  const devices: Device[] = (Array.isArray(raw?.devices) ? raw.devices : [])
    .map((d: any, i: number) => ({ name: text(d?.name) ?? `phone${i + 1}`, kind: text(d?.kind) ?? 'other', id: text(d?.id) ?? '' }))
    .filter((d: Device) => d.id !== '');
  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries((raw?.extra as Record<string, unknown>) ?? {})) if (text(v)) extra[k.trim()] = String(v).trim();
  return { tenant, heroUrl: text(raw?.heroUrl) ?? built?.heroUrl, suntoryUrl: text(raw?.suntoryUrl) ?? built?.suntoryUrl, ssoUrl: text(raw?.ssoUrl) ?? built?.ssoUrl, devices, extra };
}

export function targetVars(t: Targets, live = false): Record<string, unknown> {
  const vars: Record<string, unknown> = { ...t.extra, live };
  for (const d of t.devices) vars[d.name] = { kind: d.kind, id: d.id };
  if (t.tenant) vars.tenant = t.tenant;
  if (t.heroUrl) vars.heroUrl = t.heroUrl;
  if (t.suntoryUrl) vars.suntoryUrl = t.suntoryUrl;
  if (t.ssoUrl) vars.ssoUrl = t.ssoUrl;
  return vars;
}

export function targetProblems(file: StepFile, t: Targets, settings: Settings): string[] {
  const problems: string[] = [];
  const names = [...t.devices.map((d) => d.name), ...Object.keys(t.extra)];
  for (const name of names) {
    if (!NAME.test(name)) problems.push(`the target name "${name}" must use letters, digits and underscores`);
    if (RESERVED.has(name)) problems.push(`the target name "${name}" is taken by the browser target`);
  }
  for (const name of new Set(names)) if (names.filter((n) => n === name).length > 1) problems.push(`two targets share the name "${name}"`);

  const all = [t.tenant, t.heroUrl, t.suntoryUrl, t.ssoUrl, ...Object.values(t.extra)].filter(Boolean).join(' ').toLowerCase();
  for (const refused of settings.refusedTenants) if (all.includes(refused)) problems.push(`alice never runs against ${refused}`);
  const written = writtenIn(file);
  for (const refused of settings.refusedTenants) if (written.includes(refused)) problems.push(`the step file names ${refused}, and alice never runs against ${refused}`);

  const vars = targetVars(t);
  const wanted = new Set<string>();
  for (const m of JSON.stringify(file.steps).matchAll(/\{\{\s*target\.([A-Za-z_][A-Za-z0-9_]*)/g)) wanted.add(m[1]);
  if (Number(file.needs.browser) >= 1 && !t.heroUrl) wanted.add('tenant');
  for (const name of wanted) if (!(name in vars)) problems.push(`the step file needs the target "${name}", and the target bar leaves "${name}" empty`);
  const mobiles = Number(file.needs.mobile);
  if (mobiles > 0 && t.devices.length < mobiles) problems.push(`the step file needs ${mobiles} mobile device(s), and the target bar names ${t.devices.length}`);
  return problems;
}

// A step can name a live tenant in its own text, whatever the target bar holds.
function writtenIn(file: StepFile): string {
  return JSON.stringify(file.steps).toLowerCase();
}

export function isLive(t: Targets, settings: Settings, file?: StepFile): boolean {
  const all = [t.tenant, t.heroUrl, t.suntoryUrl, t.ssoUrl, ...Object.values(t.extra)].filter(Boolean).join(' ').toLowerCase() + (file ? ` ${writtenIn(file)}` : '');
  return settings.liveTenants.some((live) => all.includes(live));
}

const lastFile = () => join(aliceHome(), 'targets.json');

export function lastTargets(path: string): Targets | undefined {
  if (!existsSync(lastFile())) return undefined;
  try {
    const all = JSON.parse(readFileSync(lastFile(), 'utf8')) as Record<string, Targets>;
    return all[path] ?? all['*'];
  } catch {
    return undefined;
  }
}

export function rememberTargets(path: string, t: Targets): void {
  let all: Record<string, Targets> = {};
  try {
    all = JSON.parse(readFileSync(lastFile(), 'utf8'));
  } catch {
    // First use, or a damaged file: start a new one.
  }
  all[path] = t;
  all['*'] = t;
  mkdirSync(aliceHome(), { recursive: true });
  writeFileSync(lastFile(), JSON.stringify(all, null, 2));
}

function output(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 8000 }, (err, stdout) => resolve(err ? '' : stdout));
  });
}

// A missing tool lists nothing; typing the id by hand always works.
export async function listDevices(): Promise<Array<{ kind: string; id: string; label: string }>> {
  const found: Array<{ kind: string; id: string; label: string }> = [];
  for (const line of (await output('adb', ['devices', '-l'])).split('\n').slice(1)) {
    const m = /^(\S+)\s+device\b(.*)$/.exec(line.trim());
    if (!m) continue;
    const model = /model:(\S+)/.exec(m[2])?.[1] ?? '';
    found.push({ kind: m[1].startsWith('emulator-') ? 'Android emulator' : 'real Android', id: m[1], label: `${m[1]} ${model}`.trim() });
  }
  try {
    const sims = JSON.parse((await output('xcrun', ['simctl', 'list', 'devices', 'booted', '--json'])) || '{}') as { devices?: Record<string, Array<{ udid: string; name: string }>> };
    for (const [runtime, list] of Object.entries(sims.devices ?? {})) {
      for (const d of list) found.push({ kind: 'iOS Simulator', id: d.udid, label: `${d.name} (${runtime.split('.').pop()}) ${d.udid}` });
    }
  } catch {
    // simctl printed something else; skip the Simulators.
  }
  for (const id of (await output('idevice_id', ['-l'])).split('\n').map((l) => l.trim()).filter(Boolean)) {
    found.push({ kind: 'real iPhone', id, label: id });
  }
  return found;
}
