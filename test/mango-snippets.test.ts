import type { EventEmitter } from 'node:events';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newSession, runner, Stub } from './stub.js';

const PAGE = `
  <logged-in-clinic-selector><button class="logged-in-button">North</button></logged-in-clinic-selector>
  <div id="profileContainer"><p><span name="work_phone[number]">555-0100</span><mango-voice-phone-button><button id="dial">call</button></mango-voice-phone-button></p></div>
  <div id="over"></div>
  <script>
    const over = document.getElementById('over');
    const rows = { North: ['101', '1010'], South: ['202'] };
    let slowPath = '/slow', redrawMs = 0, held = false, opens = true;
    let chosen = ['North', 'South'], ticked = new Set(['101']), saved = null;
    const menu = (items) => { over.innerHTML = '<div class="mat-menu-panel">' + items.map((i) => '<button class="mat-menu-item" ' + (i[1] ? 'disabled' : '') + '><span>' + i[0] + '</span></button>').join('') + '</div>'; };
    const table = () => {
      const all = chosen.flatMap((c) => rows[c]);
      document.getElementById('rows').innerHTML = all.map((n) => '<mat-row><mat-checkbox><label><input type="checkbox" ' + (ticked.has(n) ? 'checked' : '') + ' data-n="' + n + '">x</label></mat-checkbox><mat-cell class="cdk-column-extensionNumber"> ' + n + ' </mat-cell></mat-row>').join('');
      document.querySelectorAll('#rows input').forEach((i) => (i.onchange = () => (i.checked ? ticked.add(i.dataset.n) : ticked.delete(i.dataset.n))));
    };
    const settings = () => {
      over.innerHTML = '<call-settings-dialog><mat-form-field class="clinic-filter"><div class="mat-select-trigger">clinics</div></mat-form-field><div id="rows"></div><dialog-content-actions><button class="mat-raised-button">Save</button></dialog-content-actions></call-settings-dialog><div id="panel"></div>';
      table();
      over.querySelector('.mat-select-trigger').onclick = () => {
        if (held) fetch('/held');
        if (!opens) return;
        const p = document.getElementById('panel');
        p.innerHTML = '<div class="mat-select-panel">' + Object.keys(rows).map((c) => '<mat-option style="display:block" aria-selected="' + chosen.includes(c) + '">' + c + '</mat-option>').join('') + '</div>';
        p.querySelectorAll('mat-option').forEach((o) => (o.onclick = () => { const on = o.getAttribute('aria-selected') !== 'true'; o.setAttribute('aria-selected', on); chosen = on ? [...chosen, o.textContent] : chosen.filter((c) => c !== o.textContent); fetch(slowPath, { cache: 'no-store' }).then(() => setTimeout(table, redrawMs)); }));
      };
      over.querySelector('.mat-raised-button').onclick = () => { document.title = 'saved ' + [...ticked].sort().join(','); over.innerHTML = ''; };
    };
    document.querySelector('.logged-in-button').onclick = () => { menu([['North'], ['Mango Voice Call Settings...'], ['Logout...']]); over.querySelectorAll('button')[1].onclick = settings; };
    let asks = 0;
    dial.onclick = () => { menu(asks-- > 0 ? [['Please run call settings', true]] : [['101 (Front Desk)'], ['Hold', true]]); over.querySelector('button').onclick = () => { document.title = 'called'; over.innerHTML = ''; }; };
    document.onkeydown = (e) => { if (e.key !== 'Escape') return; const p = document.getElementById('panel'); if (p && p.innerHTML) p.innerHTML = ''; else over.innerHTML = ''; };
    const pop = (status) => { over.innerHTML = '<call-pop-dialog><div class="call"><div class="name"><a href="#">Maria Lopez <i>open_in_new</i></a></div><div class="number">(555) 010-0123</div><div class="status"><i>ring_volume</i> ' + status + '</div><div class="contact-tag">Patient</div></div></call-pop-dialog>'; };
  </script>`;

vi.setConfig({ testTimeout: 20_000 });

const DELAYS: Record<string, number> = { '/slow': 2_500, '/slower': 8_000, '/held': 60_000 };

let stub: Stub;
const session = newSession();
const run = runner(session);
const reload = async () => {
  const page = await session.page();
  await page.goto(stub.url);
  return page;
};

beforeAll(async () => {
  stub = await Stub.start((r) => (r.path in DELAYS ? { json: {}, afterMs: DELAYS[r.path] } : { html: PAGE }));
});
afterAll(async () => {
  await session.close();
  await stub.stop();
});

describe('Mango snippets', () => {
  it('ticks the exact extension, not one that contains its digits, and saves', async () => {
    const page = await reload();
    expect((await run('mango.openCallSettings')).value.extensions).toEqual(['101', '1010', '202']);
    expect((await run('mango.tickExtension', { extension: 101, ticked: false })).value.changed).toBe(true);
    expect((await run('mango.tickExtension', { extension: '202' })).value.changed).toBe(true);
    expect((await run('mango.tickExtension', { extension: '202' })).value.changed).toBe(false);
    await expect(run('mango.tickExtension', { extension: '999' })).rejects.toThrow('it lists: 101, 1010, 202');
    await run('mango.saveCallSettings');
    expect(await page.title()).toBe('saved 202');
  }, 30_000);

  it('narrows the clinic filter, names an unknown clinic, and cancels', async () => {
    const page = await reload();
    await run('mango.openCallSettings');
    expect((await run('mango.chooseClinics', { clinics: 'South' })).value.extensions).toEqual(['202']);
    expect((await run('mango.chooseClinics', { clinics: 'all' })).value.extensions).toHaveLength(3);
    await expect(run('mango.chooseClinics', { clinics: ['East'] })).rejects.toThrow('offers no "East"; it offers: North, South');
    await run('mango.cancelCallSettings');
    expect(await page.locator('call-settings-dialog').count()).toBe(0);
    expect(await page.title()).toBe('');
  }, 40_000);

  it('waits for a table that Hero redraws a moment after the reply', async () => {
    const page = await reload();
    await page.evaluate('redrawMs = 1200');
    await run('mango.openCallSettings');
    expect((await run('mango.chooseClinics', { clinics: 'South' })).value.extensions).toEqual(['202']);
  });

  it('waits for a reply after 8 seconds while an unrelated request stays open', async () => {
    const page = await reload();
    await page.evaluate("slowPath = '/slower'; held = true");
    await run('mango.openCallSettings');
    expect((await run('mango.chooseClinics', { clinics: 'South' })).value.extensions).toEqual(['202']);
  }, 40_000);

  it('leaves no request listener behind when the clinic filter does not open', async () => {
    const page = await reload();
    const counts = () => ['request', 'requestfinished', 'requestfailed'].map((e) => (page as unknown as EventEmitter).listenerCount(e));
    const before = counts();
    await page.evaluate('opens = false');
    await run('mango.openCallSettings');
    await expect(run('mango.chooseClinics', { clinics: 'South' })).rejects.toThrow('the clinic filter did not open');
    expect(counts()).toEqual(before);
  });

  it('reads the phone button\'s menu and presses an item, but not a disabled one', async () => {
    const page = await reload();
    expect((await run('mango.readPhoneButton', { field: 'work' })).value).toEqual({ items: ['101 (Front Desk)', 'Hold'], awaitingCallSettings: false });
    await page.evaluate('asks = 2');
    expect((await run('mango.readPhoneButton', { field: 'work' })).value.awaitingCallSettings).toBe(false);
    await page.evaluate('asks = 9');
    expect((await run('mango.readPhoneButton', { field: 'work', timeoutMs: 0 })).value.awaitingCallSettings).toBe(true);
    await page.evaluate('asks = 0');
    await expect(run('mango.callFromButton', { field: 'work', item: 'Hold', timeoutMs: 300 })).rejects.toThrow('as disabled');
    await run('mango.callFromButton', { field: 'work', item: 101 });
    expect(await page.title()).toBe('called');
    await expect(run('mango.readPhoneButton', { field: 'fax' })).rejects.toThrow('home, work or cell');
  });

  it('waits for a call pop by number and status, and for the pop to close', async () => {
    const page = await reload();
    await page.evaluate(`setTimeout(() => pop('Ringing'), 300); setTimeout(() => pop('Answered'), 1500)`);
    expect((await run('mango.waitForCallPop', { number: '555-010-0123', status: 'Answered' })).value).toEqual({ name: 'Maria Lopez', number: '5550100123', status: 'Answered', patientLink: true, tag: 'Patient', calls: 1 });
    const e = await run('mango.waitForCallPop', { number: '1', timeoutMs: 300 }).catch((x) => x);
    expect(e.message).toContain('1 call(s), status Answered');
    expect(e.message).not.toContain('Maria');
    await expect(run('mango.waitForNoCallPop', { timeoutMs: 300 })).rejects.toThrow('still lists 1');
    await page.evaluate(`over.innerHTML = ''`);
    await run('mango.waitForNoCallPop');
  });
});
