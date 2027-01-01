import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../src/snippets/index.js';
import { findSnippet } from '../src/snippets/registry.js';
import { Session } from '../src/session.js';

export interface Seen {
  method: string;
  path: string;
  body: any;
}

type Answer = { afterMs?: number; status?: number; json?: unknown; html?: string };

export class Stub {
  readonly seen: Seen[] = [];
  private constructor(private readonly server: Server, readonly url: string) {}

  static async start(answer: (seen: Seen) => Answer): Promise<Stub> {
    let stub: Stub;
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const seen: Seen = { method: req.method!, path: req.url!, body: raw === '' ? undefined : JSON.parse(raw) };
        stub.seen.push(seen);
        const a = answer(seen);
        setTimeout(() => {
        res.writeHead(a.status ?? 200, { 'content-type': a.html === undefined ? 'application/json' : 'text/html; charset=utf-8' });
        res.end(a.html === undefined ? JSON.stringify(a.json ?? {}) : `<!doctype html><body>${a.html}</body>`);
        }, a.afterMs ?? 0);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    stub = new Stub(server, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    return stub;
  }

  stop(): Promise<void> {
    this.server.closeAllConnections();
    return new Promise((r) => this.server.close(() => r()));
  }
}

export function newSession(): Session {
  process.env.ALICE_HOME = mkdtempSync(join(tmpdir(), 'alice-home-'));
  return new Session({ headed: false, slowMoMs: 0 });
}

export const runner = (session: Session, vars: Record<string, unknown> = {}) => async (name: string, args: Record<string, unknown> = {}) =>
  ((await findSnippet(name)!.run({ session, vars }, args)) ?? {}) as { value?: any; evidenceText?: string };
