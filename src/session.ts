import type { Browser, Page } from 'playwright';

export const MAIN = 'main';

export class Session {
  private browser?: Browser;
  private readonly pages = new Map<string, Page>();

  constructor(private readonly opts: { headed: boolean; slowMoMs: number }) {}

  // Each name gets its own browser context, so two names can sign in as two people or hold two phone seats.
  async page(name: string = MAIN): Promise<Page> {
    const open = this.pages.get(name);
    if (open) return open;
    if (!this.browser) {
      // Loaded here so a run of API and person steps never needs a browser on the machine.
      const { chromium } = await import('playwright');
      this.browser = await chromium.launch({
        headless: !this.opts.headed,
        slowMo: this.opts.slowMoMs,
        // Chromium refuses a softphone's microphone request on a machine with no capture device; the fake device sends a test tone.
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
      });
    }
    const context = await this.browser.newContext({ permissions: ['microphone'], viewport: { width: 1600, height: 1000 } });
    const page = await context.newPage();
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
    await this.browser?.close();
    this.browser = undefined;
    this.pages.clear();
  }
}
