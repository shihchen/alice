import type { Session } from '../session.js';

export interface SnippetContext {
  session: Session;
  vars: Record<string, unknown>;
}

export interface SnippetReturn {
  value?: unknown;
  evidenceText?: string;
}

export type SnippetRun = (ctx: SnippetContext, args: Record<string, unknown>) => Promise<SnippetReturn | void>;

export interface Snippet {
  name: string;
  about: string;
  run: SnippetRun;
}

const snippets = new Map<string, Snippet>();

export function snippet(name: string, about: string, run: SnippetRun): void {
  if (snippets.has(name)) throw new Error(`two snippets share the name "${name}"`);
  snippets.set(name, { name, about, run });
}

export function findSnippet(name: string): Snippet | undefined {
  return snippets.get(name);
}

export function listSnippets(): Snippet[] {
  return [...snippets.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function pageName(args: Record<string, unknown>): string {
  return typeof args.as === 'string' && args.as !== '' ? args.as : 'main';
}

export function text(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== 'string' || v === '') throw new Error(`the snippet needs "${key}" under "with"`);
  return v;
}
