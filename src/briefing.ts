import type { LogEntry } from './runlog.js';
import type { Step, StepFile } from './types.js';

const WORD: Record<string, string> = { pass: 'PASS', fail: 'FAIL', 'not-sure': 'NOT SURE', skip: 'SKIPPED' };

function clean(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*m/g, '').trim();
}

function where(start: LogEntry | undefined): string {
  const t = (start?.targets ?? {}) as { tenant?: string; devices?: Array<{ name: string; kind: string; id: string }>; extra?: Record<string, string> };
  const parts: string[] = [];
  if (t.tenant) parts.push(`${t.tenant}${start?.live === true ? ' (live)' : ''}`);
  for (const d of t.devices ?? []) parts.push(`${d.name}: ${d.kind} ${d.id}`.trim());
  return parts.join(', ');
}

function checks(step: Step): string {
  if (step.expect === undefined || typeof step.expect === 'string') return '';
  const parts: string[] = [];
  for (const [kind, wanted] of Object.entries(step.expect)) {
    if (wanted !== null && typeof wanted === 'object' && !Array.isArray(wanted)) {
      for (const [k, v] of Object.entries(wanted)) parts.push(`${k} ${v === '*' ? 'present' : JSON.stringify(v)}`);
    } else {
      parts.push(`${kind} ${Array.isArray(wanted) ? wanted.join(' or ') : String(wanted)}`);
    }
  }
  return parts.join(', ');
}

// The text a tester pastes into a Jira card: what the test is, what should happen, and what happened.
export function briefing(file: StepFile, log: LogEntry[]): string {
  const start = log.find((e) => e.kind === 'start');
  const last = new Map<number, LogEntry>();
  for (const e of log) if (e.kind === 'step') last.set(e.n as number, e);

  const outcomes = file.steps.map((_, i) => (last.get(i + 1)?.outcome as string | undefined) ?? 'none');
  const passed = outcomes.filter((o) => o === 'pass').length;
  const failedAt = outcomes.findIndex((o) => o === 'fail') + 1;
  const from = typeof start?.from === 'number' ? start.from : 1;
  const open = outcomes.flatMap((o, i) => (o === 'skip' ? [`step ${i + 1} skipped`] : o === 'not-sure' ? [`step ${i + 1} not sure`] : []));
  const result = !start ? 'NOT RUN'
    : failedAt > 0 ? `FAIL at step ${failedAt}`
    : open.length > 0 ? `NOT PASSED: ${open.join(', ')}`
    : outcomes.slice(from - 1).every((o) => o === 'pass') ? (from > 1 ? `PASS from step ${from}, resumed after an earlier run` : 'PASS')
    : 'NOT FINISHED';

  const lines = [`Test briefing${file.covers.length > 0 ? ` for ${file.covers.join(', ')}` : ''}`];
  lines.push(`Expected behavior: ${file.name}`);
  lines.push(`Result: ${result} (${passed} of ${file.steps.length} steps passed)`);
  const place = where(start);
  if (start) lines.push(`Run: ${start.at.slice(0, 16).replace('T', ' ')} UTC${place ? ` on ${place}` : ''}`);
  lines.push('', 'Steps:');

  file.steps.forEach((step, i) => {
    const entry = last.get(i + 1);
    const word = entry ? WORD[entry.outcome as string] ?? String(entry.outcome) : i + 1 < from ? 'EARLIER RUN' : 'NOT RUN';
    lines.push(`${i + 1}. ${word}: ${clean(String(entry?.do ?? step.do))}`);
    const expected = typeof step.expect === 'string' ? step.expect : checks(step);
    if (step.by === 'person' && typeof step.expect === 'string') {
      const answer = entry ? { pass: 'yes', fail: 'no', 'not-sure': 'not sure' }[entry.outcome as string] : undefined;
      lines.push(`   Asked: ${step.expect}${answer ? ` Answer: ${answer}.` : ''}`);
    } else if (expected !== '') {
      lines.push(`   Expected: ${expected}`);
    }
    if (entry?.outcome === 'fail' && typeof entry.error === 'string') lines.push(`   Error: ${clean(entry.error).split('\n')[0]}`);
  });
  return lines.join('\n') + '\n';
}
