import { describe, expect, it } from 'vitest';
import { parseStepFile, StepFileError, whoIsNeeded } from '../src/stepfile.js';
import { render } from '../src/vars.js';

const problems = (text: string): string[] => {
  try {
    parseStepFile(text, 'steps/x.yaml');
  } catch (e) {
    return (e as StepFileError).problems;
  }
  return [];
};

describe('tags', () => {
  it('reads tags in lower case, once each, and refuses a tag with a space', async () => {
    const { parseStepFile } = await import('../src/stepfile.js');
    const ok = parseStepFile('name: t\ntags: [Phone, security, phone]\nsteps:\n  - { do: a, by: person }\n', 'steps/t.yaml');
    expect(ok.tags).toEqual(['phone', 'security']);
    expect(() => parseStepFile('name: t\ntags: [real phone]\nsteps:\n  - { do: a, by: person }\n', 'steps/t.yaml')).toThrow('write it with a dash');
  });
});

describe('parseStepFile', () => {
  it('reads the header and the steps', () => {
    const file = parseStepFile(
      `
name: Front desk books a family
needs: {env: qa-instance, data: garcia-household}
covers: [MOBILE-414]
steps:
  - do: Open the account
    by: script
    snippet: hero.open
    then: [explorer, person]
  - do: Call the clinic
    by: person
    say: "Hi"
  - do: Confirm the call
    by: script
    api: phone.findCall
`,
      'steps/front-desk.yaml',
    );
    expect(file.slug).toBe('front-desk');
    expect(file.needs).toEqual({ env: 'qa-instance', data: 'garcia-household' });
    expect(file.covers).toEqual(['MOBILE-414']);
    expect(file.steps[0].then).toEqual(['explorer', 'person']);
    expect(file.steps[2].snippet).toBe('phone.findCall');
  });

  it('reports every problem with its step number', () => {
    expect(
      problems(`
steps:
  - do: a
    by: robot
  - by: script
  - do: c
    by: person
    then: [script]
    colour: red
`),
    ).toEqual([
      '"name" is missing',
      'step 1 needs "by" set to script, person or explorer',
      'step 2 has no "do" sentence',
      'step 2 is a script step and names no snippet',
      'step 3 has an unknown key "colour"',
      'step 3 falls back to script, so script must be the first doer',
    ]);
  });

  it('refuses an empty snippet name', () => {
    expect(problems('name: x\nsteps:\n  - {do: a, by: person, api: ""}')).toEqual(['step 1 has an empty snippet name']);
  });

  it('refuses an environment value in a do sentence and a save named env', () => {
    expect(problems('name: x\nsteps:\n  - {do: "log in as {{env.USER}}", by: person, save: env}')).toEqual([
      'step 1 saves under "env", which names the machine\'s environment',
      'step 1 shows an environment value in its "do" sentence, which the run log would keep',
    ]);
  });

  it('says whether a test needs a person, and why', () => {
    const auto = parseStepFile('name: x\nsteps:\n  - {do: a, by: script, snippet: s}', 'x.yaml');
    expect(whoIsNeeded(auto)[0]).toContain('suits automation');
    const hybrid = parseStepFile('name: x\nsteps:\n  - {do: a, by: script, snippet: s}\n  - {do: listen, by: person, why: needs ears on a real phone}\n  - {do: b, by: person}\n  - {do: c, by: explorer}', 'x.yaml');
    expect(whoIsNeeded(hybrid)).toEqual([
      'A person does 2 of 4 steps, so this test cannot run unattended:',
      '  step 2: needs ears on a real phone',
      '  step 3: no reason written; add "why:" to the step',
      'The Explorer does 1 step(s) that have no snippet yet: 4.',
    ]);
  });

  it('refuses a file with no steps', () => {
    expect(problems('name: empty\nsteps: []')).toEqual(['"steps" must list at least one step']);
  });
});

describe('render', () => {
  it('fills text, lists and nested values', () => {
    expect(render({ a: 'x {{p.n}}', b: ['{{p.id}}'], c: 3 }, { p: { n: 'Ann', id: 5 } })).toEqual({ a: 'x Ann', b: [5], c: 3 });
  });

  it('names the environment value that is not set', () => {
    expect(() => render('{{env.ALICE_NOT_SET}}', { env: {} })).toThrow('the environment has no ALICE_NOT_SET; set it in the terminal before the run');
  });

  it('names the value that no step saved', () => {
    expect(() => render('{{p.id}}', {})).toThrow('no earlier step saved "p.id"');
  });
});
