import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { aliceHome } from './settings.js';
import { evidenceOf, failedChecks, guard, judge, requestOf, send } from './snippets/call.js';
import { pageName, snippet, text } from './snippets/registry.js';
import { securityCheck } from './snippets/security.js';
import { tool } from './tools/registry.js';

// What a file of the tester's own receives: export default (alice) => { alice.snippet(...); alice.securityCheck(...); alice.tool(...); }
export const kit = { snippet, securityCheck, tool, send, judge, requestOf, guard, failedChecks, evidenceOf, pageName, text };

export function extensionDirs(): string[] {
  return [join(aliceHome(), 'snippets'), join(aliceHome(), 'tools'), resolve('snippets', 'local')];
}

export async function loadExtensions(dirs: string[] = extensionDirs()): Promise<string[]> {
  const loaded: string[] = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).filter((f) => /\.m?js$/.test(f)).sort()) {
      const file = join(dir, name);
      try {
        const mod = (await import(pathToFileURL(file).href)) as { default?: (k: typeof kit) => unknown };
        if (typeof mod.default !== 'function') throw new Error('the file must export default a function that takes alice');
        await mod.default(kit);
        loaded.push(file);
      } catch (e) {
        // One broken file of the tester's own must not stop alice; the message names the file.
        console.error(`alice skipped ${file}: ${(e as Error).message}`);
      }
    }
  }
  return loaded;
}
