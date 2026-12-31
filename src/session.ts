import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Page, Request } from 'playwright';
import { redactBody, redactHeaders, redactUrl } from './redact.js';
import { loadSettings } from './settings.js';

export const MAIN = 'main';

export interface Call {
  at: string;
  ms: number;
  window: string;
  method: string;
  url: string;
  type: string;
  status?: number;
  failure?: string;
  requestHeaders: Record<string, string>;
  requestBody?: string;
  responseHeaders?: Record<string, string>;
  responseBody?: string;
}

export interface RecordOptions {
  types: string[];
  include: string[];
  bodies: boolean;
  maxBodyBytes: number;
}

export class Session {
  private readonly contexts = new Map<string, BrowserContext>();
  private readonly pages = new Map<string, Page>();
  private readonly cookieFiles = new Map<string, string>();

  private recording = false;
  private calls: Call[] = [];
  private reading: Promise<void>[] = [];

  constructor(private readonly opts: { headed: boolean; slowMoMs: number; fresh?: boolean; record?: RecordOptions; refused?: string[] }) {}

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
      // The last rule keeps every refused tenant's servers unreachable from a window, whether a step, a link or a redirect names them.
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--host-resolver-rules=${(this.opts.refused ?? loadSettings().refusedTenants).map((t) => `MAP *${t}* ~NOTFOUND`).join(', ')}`],
      permissions: ['microphone'],
      viewport: { width: 1600, height: 1000 },
    });
    // Hero signs in with session cookies, which Chromium drops when the window closes, so alice keeps them beside the profile.
    const saved = `${dir}.cookies.json`;
    if (this.opts.fresh) rmSync(saved, { force: true });
    if (existsSync(saved)) await context.addCookies(JSON.parse(readFileSync(saved, 'utf8'))).catch(() => undefined);
    this.cookieFiles.set(name, saved);
    context.on('requestfinished', (request) => this.keep(name, request));
    context.on('requestfailed', (request) => this.keep(name, request));
    const page = context.pages()[0] ?? (await context.newPage());
    this.contexts.set(name, context);
    this.pages.set(name, page);
    return page;
  }

  startRecording(): void {
    this.calls = [];
    this.reading = [];
    this.recording = true;
  }

  async stopRecording(): Promise<Call[]> {
    // An answer that arrived at the step's last moment still has its body in flight.
    await new Promise((r) => setTimeout(r, 300));
    this.recording = false;
    await Promise.all(this.reading);
    const calls = this.calls.sort((a, b) => a.at.localeCompare(b.at));
    this.calls = [];
    return calls;
  }

  private keep(window: string, request: Request): void {
    if (!this.recording) return;
    const rec = this.opts.record ?? { types: ['xhr', 'fetch'], include: [], bodies: true, maxBodyBytes: 262_144 };
    if (!rec.types.includes(request.resourceType())) return;
    if (rec.include.length > 0 && !rec.include.some((part) => request.url().includes(part))) return;
    const cap = (text: string) => (text.length > rec.maxBodyBytes ? `${text.slice(0, rec.maxBodyBytes)}\n[cut at ${rec.maxBodyBytes} characters]` : text);
    const read = async (): Promise<void> => {
      const timing = request.timing();
      const call: Call = {
        at: new Date(timing.startTime > 0 ? timing.startTime : Date.now()).toISOString(),
        ms: Math.max(0, Math.round(timing.responseEnd)),
        window,
        method: request.method(),
        url: redactUrl(request.url()),
        type: request.resourceType(),
        requestHeaders: redactHeaders(await request.allHeaders().catch(() => request.headers())),
      };
      const sent = request.postData();
      if (rec.bodies && sent) call.requestBody = cap(redactBody(sent));
      const response = await request.response().catch(() => null);
      if (!response) {
        call.failure = request.failure()?.errorText ?? 'no answer';
      } else {
        call.status = response.status();
        const headers = await response.allHeaders().catch(() => response.headers());
        call.responseHeaders = redactHeaders(headers);
        const type = headers['content-type'] ?? '';
        if (rec.bodies && /json|text|xml|html|javascript|x-www-form-urlencoded/.test(type)) {
          const body = await response.text().catch(() => undefined);
          if (body !== undefined && body !== '') call.responseBody = cap(redactBody(body));
        }
      }
      this.calls.push(call);
    };
    this.reading.push(read().catch(() => undefined));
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
