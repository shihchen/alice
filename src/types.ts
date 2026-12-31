export type Doer = 'script' | 'person' | 'explorer';

export const DOERS: readonly Doer[] = ['script', 'person', 'explorer'];

export interface Step {
  do: string;
  by: Doer;
  snippet?: string;
  with?: Record<string, unknown>;
  then?: Doer[];
  say?: string;
  expect?: string | Record<string, unknown>;
  save?: string;
  why?: string;
  ask?: string;
}

export interface StepFile {
  name: string;
  slug: string;
  path: string;
  needs: Record<string, string>;
  covers: string[];
  tags: string[];
  tools: string[];
  steps: Step[];
}

export type Outcome = 'pass' | 'fail' | 'not-sure';

export interface StepResult {
  outcome: Outcome;
  value?: unknown;
  note?: string;
  evidenceText?: string;
}

export type Answer = 'yes' | 'no' | 'not sure';

export interface Ask {
  enter(prompt: string): Promise<void>;
  choice(prompt: string): Promise<Answer>;
  text(prompt: string): Promise<string>;
}

export type Mode = 'step' | 'slow' | 'full';
