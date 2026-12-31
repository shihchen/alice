import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';

export interface Settings {
  port: number;
  tools: string[] | undefined;
  liveTenants: string[];
  refusedTenants: string[];
  network: { types: string[]; include: string[]; bodies: boolean; maxBodyBytes: number };
}

export function aliceHome(): string {
  return process.env.ALICE_HOME ?? join(homedir(), '.alice');
}

export function loadSettings(): Settings {
  const file = join(aliceHome(), 'settings.yaml');
  const raw = existsSync(file) ? ((parse(readFileSync(file, 'utf8')) ?? {}) as Record<string, any>) : {};
  const list = (v: unknown, fallback: string[]): string[] => (Array.isArray(v) ? v.map(String) : fallback);
  return {
    port: Number.isInteger(raw.port) ? raw.port : 4600,
    tools: Array.isArray(raw.tools) ? raw.tools.map(String) : undefined,
    liveTenants: list(raw.liveTenants, ['waynedental']),
    // No run may touch this tenant: its live key reaches a real practice.
    refusedTenants: [...new Set([...list(raw.refusedTenants, []), 'hendersondental'])],
    network: {
      types: list(raw.network?.types, ['xhr', 'fetch']),
      include: list(raw.network?.include, []),
      bodies: raw.network?.bodies !== false,
      maxBodyBytes: Number.isInteger(raw.network?.maxBodyBytes) ? raw.network.maxBodyBytes : 262_144,
    },
  };
}
