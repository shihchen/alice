import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseStepFile } from '../src/stepfile.js';
import { strictProblems } from '../src/strict.js';
import type { Settings } from '../src/settings.js';

const settings = { liveTenants: ['waynedental'], refusedTenants: ['hendersondental'] } as Settings;
const found = (text: string) => strictProblems(parseStepFile(text, 'steps/x.yaml'), settings).join('\n');

const GOOD = `name: A page opens
tags: [demo]
steps:
  - { do: "Open {{target.heroUrl}}", by: script, snippet: web.open, with: { url: "{{target.heroUrl}}" } }
  - { do: Read the title, by: script, snippet: web.title, save: title }
  - { do: "Look at {{title}} on {{target.phone1.id}}", by: person, why: needs eyes, expect: Is the title right? }
`;

describe('strictProblems', () => {
  it('passes a file that follows the rules', () => {
    expect(found(GOOD)).toBe('');
  });

  it('wants tags and a why on each person step', () => {
    const out = found('name: t\nsteps:\n  - { do: a, by: person }\n');
    expect(out).toContain('"tags" is missing');
    expect(out).toContain('step 1 is a person step with no "why"');
  });

  it('refuses a tenant, a Curve address and a device id', () => {
    const out = found(`name: t
tags: [x]
steps:
  - { do: Open Hero on WayneDental, by: script, snippet: web.open, with: { url: "https://abcus0.hero.abc.cdhero.net/" } }
  - { do: Tap on emulator-5554, by: person, why: hands }
  - { do: Tap on 00008030-001A2B3C4D5E6F70, by: person, why: hands }
`);
    expect(out).toContain('step 1 names the tenant waynedental');
    expect(out).toContain('step 1 names the address abcus0.hero.abc.cdhero.net');
    expect(out).toContain('step 2 holds an emulator number');
    expect(out).toContain('step 3 holds an iPhone id');
  });

  it('refuses a name that no earlier step saved, and takes one a later step reads', () => {
    const out = found(`name: t
tags: [x]
steps:
  - { do: "Call {{extension}}", by: script, snippet: suntory.call, with: { destination: "{{extension.number}}" } }
  - { do: Type it, by: person, why: on the phone, ask: Extension, save: extension }
  - { do: "Call {{extension}}", by: script, snippet: suntory.call, with: { destination: "{{env.NUMBER}}" } }
`);
    expect(out).toContain('step 1 reads {{extension}}');
    expect(out).not.toContain('step 3');
  });

  it('keeps security steps on a sandbox and written secrets out', () => {
    const out = found(`name: t
tags: [security]
steps:
  - { do: a, by: script, security: no-token, with: { url: "{{target.ssoUrl}}/x", live: allowed } }
  - { do: b, by: script, snippet: suntory.signIn, with: { username: tester, password: hunter2 } }
  - { do: c, by: script, snippet: suntory.signIn, with: { password: "{{env.PASSWORD}}" } }
`);
    expect(out).toContain('lacks the tag sandbox-only');
    expect(out).toContain('step 1 says "live: allowed"');
    expect(out).toContain('step 2 holds a written value for "password"');
    expect(out).not.toContain('step 3');
  });
});

describe('alice publish', () => {
  const cli = resolve('dist/cli.js');
  const repo = () => {
    const dir = mkdtempSync(join(tmpdir(), 'alice-publish-'));
    const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
    git('init', '-q');
    git('config', 'user.email', 'tester@example.com');
    git('config', 'user.name', 'Tester');
    git('config', 'commit.gpgsign', 'false');
    mkdirSync(join(dir, 'steps'));
    writeFileSync(join(dir, 'other.txt'), 'unrelated');
    return { dir, git };
  };
  const publish = (dir: string, file: string) => {
    try {
      return { code: 0, out: execFileSync('node', [cli, 'publish', file, '--no-push'], { cwd: dir, encoding: 'utf8' }) };
    } catch (e) {
      const err = e as { status: number; stdout: string; stderr: string };
      return { code: err.status, out: err.stdout + err.stderr };
    }
  };

  it('commits the step file alone and prints the report lines', () => {
    const { dir, git } = repo();
    writeFileSync(join(dir, 'steps', 'a-page-opens.yaml'), GOOD);
    const first = publish(dir, 'steps/a-page-opens.yaml');
    expect(first.code).toBe(0);
    expect(first.out).toContain('(new), 3 steps: 2 script, 1 person, 0 explorer');
    expect(first.out).toContain('CHECK: alice check --strict exit 0');
    expect(first.out).toMatch(/COMMIT: [0-9a-f]{7,}, not pushed/);
    expect(first.out).toContain('A PERSON DOES: 3 (needs eyes)');
    expect(git('log', '-1', '--format=%s').trim()).toBe('Add the step file a-page-opens');
    expect(git('show', '--stat', '--format=', 'HEAD')).not.toContain('other.txt');
    expect(publish(dir, 'steps/a-page-opens.yaml').out).toContain('no change to commit');
  });

  it('commits nothing when the strict check fails or the file sits outside steps', () => {
    const { dir, git } = repo();
    writeFileSync(join(dir, 'steps', 'bad.yaml'), 'name: t\nsteps:\n  - { do: a, by: person }\n');
    const bad = publish(dir, 'steps/bad.yaml');
    expect(bad.code).toBe(1);
    expect(bad.out).toContain('not committed: the check failed');
    writeFileSync(join(dir, 'elsewhere.yaml'), GOOD);
    expect(publish(dir, 'elsewhere.yaml').code).toBe(2);
    expect(git('status', '--porcelain')).toContain('?? steps/');
    expect(() => git('log', '-1')).toThrow();
  });
});

describe('a tenant written into a step', () => {
  it('makes the run live, and a refused tenant stops the run', async () => {
    const { cleanTargets, isLive, targetProblems } = await import('../src/targets.js');
    const sandbox = cleanTargets({ tenant: 'shihchen517' });
    const plain = parseStepFile('name: t\nsteps:\n  - { do: Open, by: script, snippet: web.open, with: { url: "{{target.heroUrl}}" } }\n', 'steps/x.yaml');
    const live = parseStepFile('name: t\nsteps:\n  - { do: Open, by: script, snippet: web.open, with: { url: "https://WayneDentalus0.hero.waynedental.cdhero.net/" } }\n', 'steps/x.yaml');
    const refused = parseStepFile('name: t\nsteps:\n  - { do: Open Hero on hendersondental, by: person }\n', 'steps/x.yaml');
    expect(isLive(sandbox, settings, plain)).toBe(false);
    expect(isLive(sandbox, settings, live)).toBe(true);
    expect(targetProblems(plain, sandbox, settings)).toEqual([]);
    expect(targetProblems(refused, sandbox, settings).join()).toContain('the step file names hendersondental');
  });
});
