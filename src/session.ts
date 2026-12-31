import type { Browser, Page } from 'playwright';

export class Session {
  private browser?: Browser;
  private current?: Page;

  constructor(private readonly opts: { headed: boolean; slowMoMs: number }) {}

  async page(): Promise<Page> {
    if (!this.current) {
      // Loaded here so a run of API and person steps never needs a browser on the machine.
      const { chromium } = await import('playwright');
      this.browser = await chromium.launch({ headless: !this.opts.headed, slowMo: this.opts.slowMoMs });
      this.current = await this.browser.newPage();
    }
    return this.current;
  }

  hasPage(): boolean {
    return this.current !== undefined;
  }

  async screenshot(path: string): Promise<boolean> {
    if (!this.current) return false;
    await this.current.screenshot({ path });
    return true;
  }

  async close(): Promise<void> {
    await this.browser?.close();
    this.browser = undefined;
    this.current = undefined;
  }
}
