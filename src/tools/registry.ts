import type { LiveRun } from '../runner.js';

export interface ToolRecord {
  text?: string;
  files?: string[];
  summary?: string;
}

export interface ToolContext {
  live: LiveRun;
  n: number;
  input: Record<string, unknown>;
  // Names an evidence file for this step and this try, such as step-004.network.json.
  fileName(ext: string): string;
}

export interface StepTool {
  name: string;
  label: string;
  about: string;
  // "text" opens a text box, "button" acts at once, "switch" turns the tool on for a step or the whole run.
  kind: 'text' | 'button' | 'switch';
  run?(ctx: ToolContext): Promise<ToolRecord | undefined>;
  beforeStep?(ctx: ToolContext): Promise<void>;
  afterStep?(ctx: ToolContext): Promise<ToolRecord | undefined>;
}

const tools = new Map<string, StepTool>();

export function tool(t: StepTool): void {
  if (tools.has(t.name)) throw new Error(`two step tools share the name "${t.name}"`);
  tools.set(t.name, t);
}

export function findTool(name: string): StepTool | undefined {
  return tools.get(name);
}

export function listTools(): StepTool[] {
  return [...tools.values()];
}
