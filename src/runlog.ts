import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface LogEntry {
  kind: 'start' | 'carried' | 'step' | 'tool' | 'end';
  at: string;
  [key: string]: unknown;
}

export class RunLog {
  readonly dir: string;
  private readonly file: string;

  constructor(runsRoot: string, slug: string, now: Date = new Date()) {
    this.dir = join(runsRoot, slug, now.toISOString().replace(/[:.]/g, '-'));
    mkdirSync(this.dir, { recursive: true });
    this.file = join(this.dir, 'run.jsonl');
  }

  write(entry: Omit<LogEntry, 'at'>): void {
    appendFileSync(this.file, JSON.stringify({ ...entry, at: new Date().toISOString() }) + '\n');
  }

  evidenceName(n: number, ext: string): string {
    return `step-${String(n).padStart(3, '0')}.${ext}`;
  }

  saveText(name: string, text: string): void {
    writeFileSync(join(this.dir, name), text);
  }
}

export function readRun(dir: string): LogEntry[] {
  const file = join(dir, 'run.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as LogEntry);
}

// Two step files in different folders can share a file name, so a run belongs to a step file by its full path.
export function runDirsOf(runsRoot: string, slug: string, path: string): string[] {
  const dir = join(runsRoot, slug);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .map((name) => join(dir, name))
    .filter((run) => readRun(run).some((e) => e.kind === 'start' && e.file === path));
}

export function latestRunDir(runsRoot: string, slug: string, path: string): string | undefined {
  return runDirsOf(runsRoot, slug, path).at(-1);
}

export function savedBefore(runsRoot: string, slug: string, path: string, from: number): Record<string, unknown> {
  const vars: Record<string, unknown> = {};
  // Every earlier run counts, oldest first: a failed resume saves nothing, and the values of the run before it still hold.
  for (const dir of runDirsOf(runsRoot, slug, path)) {
    for (const entry of readRun(dir)) {
      if (entry.kind === 'carried') Object.assign(vars, entry.vars as Record<string, unknown>);
      if (entry.kind === 'step' && (entry.n as number) < from && entry.outcome !== 'fail' && entry.save) {
        const save = entry.save as { name: string; value: unknown; hidden?: boolean };
        // A hidden value never reached the log, so a resumed run asks the person again.
        if (!save.hidden) vars[save.name] = save.value;
      }
    }
  }
  return vars;
}
