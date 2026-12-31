import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright';

export const MAIN = 'main';

export class Session {
  private readonly contexts = new Map<string, BrowserContext>();
  private readonly pages = new Map<string, Page>();
  private readonly cookieFiles = new Map<string, string>();

  constructor(private readonly opts: { headed: boolean; slowMoMs: number; fresh?: boolean }) {}

  // Each name gets its own browser profile, so two names can sign in as two people or hold two phone seats.
  async page(name: string = MAIN): Promise<Page> {
    const open = this.pages.get(name);
    if (open) return open;
    // Loaded here so a run of API and person steps never needs a browser on the machine.
    const { chromium } = await import('playwright');
    // The profile stays on disk between runs, so a sign-in with an emailed code is needed once and a resumed run is still signed in.
    const dir = join(process.env.ALICE_HOME ?? join(homedir(), '.alice'), 'profiles', name.replace(/[^A-Za-z0-9_-]/g, '_'));
    if (this.opts.fresh) rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const context = await chromium.launchPersistentContext(dir, {
      headless: !this.opts.headed,
      slowMo: this.opts.slowMoMs,
      // Chromium refuses a softphone's microphone request on a machine with no capture device; the fake device sends a test tone.
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
      permissions: ['microphone'],
      viewport: { width: 1600, height: 1000 },
    });
    // Hero signs in with session cookies, which Chromium drops when the window closes, so alice keeps them beside the profile.
    const saved = `${dir}.cookies.json`;
    if (this.opts.fresh) rmSync(saved, { force: true });
    if (existsSync(saved)) await context.addCookies(JSON.parse(readFileSync(saved, 'utf8'))).catch(() => undefined);
    this.cookieFiles.set(name, saved);
    const page = context.pages()[0] ?? (await context.newPage());
    this.contexts.set(name, context);
    this.pages.set(name, page);
    return page;
  }

  hasPage(): boolean {
    return this.pages.size > 0;
  }

  async screenshots(pathFor: (name: string) => string): Promise<string[]> {
    const taken: string[] = [];
    for (const [name, page] of this.pages) {
      const path = pathFor(name);
      // One page that refuses a screenshot must not cost the evidence of the others.
      const ok = await page.screenshot({ path }).then(() => true, () => false);
      if (ok) taken.push(path);
    }
    return taken;
  }

  async close(): Promise<void> {
    for (const [name, context] of this.contexts) {
      const cookies = await context.cookies().catch(() => undefined);
      const file = this.cookieFiles.get(name);
      if (cookies && file) writeFileSync(file, JSON.stringify(cookies), { mode: 0o600 });
      await context.close().catch(() => undefined);
    }
    this.contexts.clear();
    this.pages.clear();
  }
}
