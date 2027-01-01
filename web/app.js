'use strict';

const root = document.getElementById('root');
const drafts = new Map();
const opened = new Set();
const loaded = new Map();
let S;
let T;
let devicesFound = [];
let lastJson = '';

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

function put(el, ...children) {
  el.replaceChildren(...children.flat(Infinity).filter((c) => c !== undefined && c !== null && c !== false && c !== '').map((c) => (c instanceof Node ? c : document.createTextNode(String(c)))));
}

function toast(message) {
  const el = document.getElementById('toast');
  if (!el) return alert(message);
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.hidden = true), 7000);
}

async function get(path) {
  const res = await fetch(path);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? res.statusText);
  return body;
}

async function post(action, body = {}) {
  // Every button rests until the server has answered and the page has drawn again, so a double click sends one request.
  for (const b of document.querySelectorAll('button')) b.disabled = true;
  try {
    return await postOnce(action, body);
  } finally {
    lastJson = '';
    if (document.body.dataset.page === 'run') await refreshRun().catch(() => undefined);
  }
}

async function postOnce(action, body = {}) {
  const res = await fetch(`/api/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => ({}));
  if (res.status === 409 && out.needsLiveConfirm) {
    const tenant = body.targets?.tenant ?? 'this tenant';
    if (confirm(`"${tenant}" is a LIVE tenant. Steps will act on live data. Start the run?`)) return postOnce(action, { ...body, confirmLive: true });
    return undefined;
  }
  if (!res.ok) {
    toast(out.error ?? res.statusText);
    return undefined;
  }
  return out;
}

function field(key, fallback = '', attrs = {}) {
  return h('input', {
    type: 'text', 'data-key': key, value: drafts.has(key) ? drafts.get(key) : fallback,
    oninput: (e) => drafts.set(key, e.target.value), ...attrs,
  });
}

function draft(key, fallback = '') {
  return drafts.has(key) ? drafts.get(key) : fallback;
}

function redraw(render) {
  const active = document.activeElement;
  const key = active?.dataset?.key;
  const pos = key && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : undefined;
  const scroll = window.scrollY;
  render();
  if (key) {
    const again = document.querySelector(`[data-key="${CSS.escape(key)}"]`);
    if (again) {
      again.focus();
      if (pos && again.setSelectionRange) again.setSelectionRange(pos[0], pos[1]);
    }
  }
  window.scrollTo(0, scroll);
}

function when(iso) {
  return iso ? new Date(iso).toLocaleString() : '';
}

// ---------- library page ----------

async function libraryPage() {
  const data = await get('/api/library');
  const draw = () => {
    // Every word must match: "tag:phone" matches that exact tag, any other word matches any text of the step file.
    const words = draft('q').toLowerCase().split(/\s+/).filter(Boolean);
    const files = data.files.filter((f) => words.every((w) => (w.startsWith('tag:') ? (f.tags ?? []).includes(w.slice(4)) : JSON.stringify(f).toLowerCase().includes(w))));
    const counts = new Map();
    for (const f of data.files) for (const t of f.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
    const toggle = (t) => {
      const has = words.includes(`tag:${t}`);
      drafts.set('q', (has ? words.filter((w) => w !== `tag:${t}`) : [...words, `tag:${t}`]).join(' '));
      redraw(draw);
    };
    const chip = (t, n) => h('button', { class: `tag ${words.includes(`tag:${t}`) ? 'on' : ''}`, onclick: () => toggle(t) }, n === undefined ? t : `${t} ${n}`);
    put(root, 
      h('div', { class: 'row' }, field('q', '', { placeholder: 'Filter by name, need, card or tag:phone', class: 'grow', oninput: (e) => { drafts.set('q', e.target.value); redraw(draw); } }),
        h('span', { class: 'muted' }, `${files.length} of ${data.files.length} step files in ${data.steps}/`)),
      counts.size ? h('div', { class: 'row' }, [...counts].sort((a, b) => a[0].localeCompare(b[0])).map(([t, n]) => chip(t, n))) : '',
      files.map((f) =>
        h('div', { class: 'lib' },
          h('div', {},
            h('a', { class: 'name', href: `/run?file=${encodeURIComponent(f.rel)}` }, f.name),
            h('div', { class: 'muted' }, f.rel),
            (f.tags ?? []).length ? h('div', { class: 'row' }, f.tags.map((t) => chip(t))) : '',
            f.problem
              ? h('div', { class: 'problem' }, f.problem)
              : h('div', { class: 'muted' },
                  `${f.steps} steps: ${f.script} script, ${f.person} person, ${f.explorer} explorer`,
                  Object.keys(f.needs).length ? ` · needs ${Object.entries(f.needs).map(([k, v]) => `${k}: ${v}`).join(', ')}` : '',
                  f.covers.length ? ` · covers ${f.covers.join(', ')}` : '')),
          f.problem ? '' : h('div', { class: 'muted', style: 'text-align:right' },
            h('span', { class: `badge ${f.running ? 'running' : f.last === 'passed' ? 'pass' : f.last === 'did not pass' ? 'fail' : ''}` }, f.running ? 'running now' : f.last),
            h('div', {}, when(f.lastAt), f.seconds !== undefined ? ` · ${f.seconds} s` : '')))),
    );
  };
  redraw(draw);
}

// ---------- run page ----------

const fileParam = new URLSearchParams(location.search).get('file');

function isLiveTarget() {
  const all = [T.tenant, T.heroOver, T.suntoryOver, T.ssoOver].filter(Boolean).join(' ').toLowerCase();
  return S.liveTenants.some((t) => all.includes(t));
}

function builtAddresses() {
  const t = (T.tenant ?? '').trim().toLowerCase();
  return t ? { heroUrl: `https://${t}us0.hero.${t}.cdhero.net/`, suntoryUrl: `https://suntory.${t}.cdapps.net/${t}us0/`, ssoUrl: `https://sso.${t}.cdhero.net` } : { heroUrl: '', suntoryUrl: '', ssoUrl: '' };
}

function targetInput(obj, prop, placeholder, key, cls = 'grow') {
  return h('input', {
    type: 'text', class: cls, 'data-key': key, placeholder, value: obj[prop] ?? '', disabled: S.live,
    oninput: (e) => { obj[prop] = e.target.value; if (prop === 'tenant') redraw(drawRun); },
  });
}

function targetPanel() {
  const built = builtAddresses();
  const needs = Object.entries(S.file.needs).map(([k, v]) => `${k}: ${v}`).join(', ');
  return h('section', { class: 'panel' },
    h('h2', {}, 'Targets ', isLiveTarget() ? h('span', { class: 'livemark' }, 'LIVE') : ''),
    needs ? h('div', { class: 'muted' }, `This step file needs ${needs}.`) : '',
    h('div', { class: 'row' }, h('label', {}, 'Browser tenant'), targetInput(T, 'tenant', 'such as waynedental or shihchen419', 't:tenant')),
    h('div', { class: 'row' }, h('label', {}, 'Hero address'), targetInput(T, 'heroOver', built.heroUrl || 'built from the tenant', 't:hero')),
    h('div', { class: 'row' }, h('label', {}, 'Suntory address'), targetInput(T, 'suntoryOver', built.suntoryUrl || 'built from the tenant', 't:suntory')),
    h('div', { class: 'row' }, h('label', {}, 'Sign-in address'), targetInput(T, 'ssoOver', built.ssoUrl || 'built from the tenant', 't:sso')),
    T.devices.map((d, i) =>
      h('div', { class: 'row' },
        h('label', {}, `Mobile ${i + 1}`),
        targetInput(d, 'name', 'name', `t:d${i}:name`, ''),
        h('select', { disabled: S.live, onchange: (e) => (d.kind = e.target.value) }, S.deviceKinds.map((k) => h('option', { selected: k === d.kind }, k))),
        h('input', {
          type: 'text', class: 'grow', 'data-key': `t:d${i}:id`, list: 'devices', placeholder: 'emulator number, serial number or Simulator id', value: d.id, disabled: S.live,
          oninput: (e) => {
            d.id = e.target.value;
            const hit = devicesFound.find((f) => f.id === d.id);
            if (hit && d.kind !== hit.kind) { d.kind = hit.kind; redraw(drawRun); }
          },
        }),
        h('button', { disabled: S.live, onclick: () => { T.devices.splice(i, 1); redraw(drawRun); } }, 'Remove'))),
    T.extra.map((x, i) =>
      h('div', { class: 'row' },
        h('label', {}, 'Other target'),
        targetInput(x, 'name', 'name, such as deskPhone', `t:x${i}:name`, ''),
        targetInput(x, 'value', 'value', `t:x${i}:value`),
        h('button', { disabled: S.live, onclick: () => { T.extra.splice(i, 1); redraw(drawRun); } }, 'Remove'))),
    h('datalist', { id: 'devices' }, devicesFound.map((d) => h('option', { value: d.id }, `${d.kind}: ${d.label}`))),
    S.live ? '' : h('div', { class: 'row' },
      h('button', { onclick: () => { T.devices.push({ name: `phone${T.devices.length + 1}`, kind: S.deviceKinds[0], id: '' }); redraw(drawRun); } }, 'Add device'),
      h('button', { onclick: async () => {
        devicesFound = await get('/api/devices').catch(() => []);
        toast(devicesFound.length ? `Found ${devicesFound.length} device(s); pick one in a device's id box.` : 'adb and simctl list no device on this machine.');
        redraw(drawRun);
      } }, 'List devices'),
      h('button', { onclick: () => { T.extra.push({ name: '', value: '' }); redraw(drawRun); } }, 'Add other target'),
      h('span', { class: 'muted' }, 'Steps read these as {{target.tenant}}, {{target.suntoryUrl}}, {{target.phone1.id}}.')),
  );
}

function targetsToSend() {
  return {
    tenant: T.tenant, heroUrl: T.heroOver, suntoryUrl: T.suntoryOver, ssoUrl: T.ssoOver,
    devices: T.devices,
    extra: Object.fromEntries(T.extra.filter((x) => x.name.trim() !== '').map((x) => [x.name.trim(), x.value])),
  };
}

function targetsFromState(t) {
  const tenant = t.tenant ?? '';
  const b = tenant ? { heroUrl: `https://${tenant}us0.hero.${tenant}.cdhero.net/`, suntoryUrl: `https://suntory.${tenant}.cdapps.net/${tenant}us0/`, ssoUrl: `https://sso.${tenant}.cdhero.net` } : {};
  return {
    tenant,
    heroOver: t.heroUrl && t.heroUrl !== b.heroUrl ? t.heroUrl : '',
    suntoryOver: t.suntoryUrl && t.suntoryUrl !== b.suntoryUrl ? t.suntoryUrl : '',
    ssoOver: t.ssoUrl && t.ssoUrl !== b.ssoUrl ? t.ssoUrl : '',
    devices: (t.devices ?? []).map((d) => ({ ...d })),
    extra: Object.entries(t.extra ?? {}).map(([name, value]) => ({ name, value })),
  };
}

function controlPanel() {
  const busy = S.running !== undefined || S.auto !== undefined;
  const switches = S.tools.filter((t) => t.kind === 'switch');
  const total = S.file.steps.length;
  const status = S.pending ? `Step ${S.pending.n} waits for your answer.`
    : S.running !== undefined ? `Step ${S.running} is running.`
    : S.live ? 'The run is open. Click Run on a step, or Run all.' : '';
  if (!S.live) {
    return h('section', { class: 'panel bar' },
      h('div', { class: 'row' },
        h('button', { class: 'primary', disabled: !!S.other, onclick: () => post('start', { file: S.rel, targets: targetsToSend(), fresh: draft('fresh', false) === true }) }, 'Start run'),
        h('label', { style: 'min-width:0' }, h('input', { type: 'checkbox', checked: draft('fresh', false) === true, onchange: (e) => drafts.set('fresh', e.target.checked) }), ' forget the saved sign-in'),
        S.entries.length ? briefingButton() : '',
        S.other ? h('span', { class: 'problem' }, `The run of "${S.other.name}" is still open. `, h('a', { href: `/run?file=${encodeURIComponent(S.other.rel)}` }, 'Go there')) : '',
        S.end ? h('span', { class: 'muted' }, `Below: the last run, ${S.end.passed ? 'passed' : 'not passed'}, ${when(S.end.at)}.`) : S.entries.length ? h('span', { class: 'muted' }, 'Below: the last run, which did not finish.') : ''),
      S.file.who.map((line) => h('div', { class: 'muted' }, line)));
  }
  return h('section', { class: 'panel bar' },
    h('div', { class: 'row' },
      h('button', { class: 'primary', disabled: busy, onclick: () => post('run-to', { n: total }) }, 'Run all'),
      h('button', { disabled: S.auto === undefined, onclick: () => post('stop') }, 'Stop after this step'),
      h('button', { onclick: () => { if (confirm('End the run and close the test windows?')) post('end'); } }, 'End run'),
      briefingButton(),
      switches.map((t) => h('label', { style: 'min-width:0', title: t.about },
        h('input', { type: 'checkbox', checked: S.switches[t.name]?.run === true, onchange: (e) => post('switch', { tool: t.name, on: e.target.checked }) }), ` ${t.label}: every step`)),
      h('span', { class: 'muted' }, status)));
}

let briefingText;

async function showBriefing() {
  const out = await get(`/api/briefing?file=${encodeURIComponent(S.rel)}`).catch((e) => toast(e.message));
  if (!out) return;
  briefingText = out.text;
  redraw(drawRun);
}

async function copyBriefing() {
  const box = document.getElementById('briefing');
  box.select();
  // A page opened from another machine over http has no clipboard access, so the old copy command is the fallback.
  const done = await navigator.clipboard?.writeText(briefingText).then(() => true, () => false) ?? false;
  toast(done || document.execCommand('copy') ? 'Copied. Paste the text into the Jira card.' : 'Press Ctrl-C or Cmd-C to copy the selected text.');
}

function briefingButton() {
  return h('button', { title: 'Show this run as a short text for a Jira card', onclick: showBriefing }, 'Test briefing');
}

function briefingPanel() {
  if (briefingText === undefined) return '';
  return h('section', { class: 'panel' },
    h('h2', {}, 'Test briefing'),
    h('textarea', { id: 'briefing', readonly: true, rows: Math.min(30, briefingText.split('\n').length + 1), style: 'width:100%;font:13px ui-monospace,monospace' }, briefingText),
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: copyBriefing }, 'Copy'),
      h('button', { onclick: showBriefing }, 'Refresh'),
      h('button', { onclick: () => { briefingText = undefined; redraw(drawRun); } }, 'Close')));
}

function evidenceUrl(name) {
  return `/evidence?dir=${encodeURIComponent(S.dir)}&name=${encodeURIComponent(name)}`;
}

function shots(files) {
  const pngs = (files ?? []).filter((f) => f.endsWith('.png'));
  const others = (files ?? []).filter((f) => !f.endsWith('.png') && !f.endsWith('.network.json'));
  return [
    pngs.length ? h('div', { class: 'shots' }, pngs.map((f) => h('a', { href: evidenceUrl(f), target: '_blank' }, h('img', { src: evidenceUrl(f), loading: 'lazy', alt: f }), h('span', {}, f)))) : '',
    others.map((f) => h('div', {}, h('a', { href: evidenceUrl(f), target: '_blank' }, f))),
  ];
}

function callsView(file, n) {
  const key = `calls:${file}`;
  const calls = loaded.get(file);
  const body = () => {
    if (!calls) return h('div', { class: 'muted' }, 'Loading…');
    const q = draft(`f:${file}`).toLowerCase();
    const rows = calls.map((c, i) => ({ c, i })).filter(({ c }) => `${c.method} ${c.status ?? ''} ${c.url}`.toLowerCase().includes(q));
    return [
      h('div', { class: 'row' }, field(`f:${file}`, '', { placeholder: 'Filter by address, method or status', class: 'grow', oninput: (e) => { drafts.set(`f:${file}`, e.target.value); redraw(drawRun); } }),
        h('span', { class: 'muted' }, `${rows.length} of ${calls.length}`)),
      h('table', { class: 'calls' }, rows.map(({ c, i }) => {
        const id = `${file}#${i}`;
        return [
          h('tr', { class: `call ${c.status === undefined || c.status >= 400 ? 'bad' : ''}`, onclick: () => { opened.has(id) ? opened.delete(id) : opened.add(id); redraw(drawRun); } },
            h('td', { class: 'w1' }, c.method), h('td', { class: 'w2' }, c.status ?? 'fail'), h('td', { title: c.url }, c.url.replace(/^https?:\/\//, '')), h('td', { class: 'w3' }, `${c.ms} ms`)),
          opened.has(id) ? h('tr', {}, h('td', { colspan: 4, style: 'white-space:normal' }, makeRow(file, i, n), h('pre', { class: 'detail' }, pretty(c)))) : '',
        ];
      })),
    ];
  };
  return h('details', { open: opened.has(key), ontoggle: async (e) => {
    if (e.target.open === opened.has(key)) return;
    e.target.open ? opened.add(key) : opened.delete(key);
    if (e.target.open && !loaded.has(file)) {
      loaded.set(file, await get(evidenceUrl(file)).catch(() => []));
      redraw(drawRun);
    }
  } }, h('summary', {}, 'Show the calls'), opened.has(key) ? body() : '');
}

function makeRow(file, index, n) {
  const key = (name) => `mk:${file}#${index}:${name}`;
  const box = (name, label, on = false) => h('label', { style: 'min-width:0' },
    h('input', { type: 'checkbox', checked: draft(key(name), on) === true, onchange: (e) => drafts.set(key(name), e.target.checked) }), ` ${label}`);
  return h('div', { class: 'row' },
    h('span', { class: 'muted' }, `Add after step ${n}:`),
    box('api', 'API step', true),
    S.checks.map((c) => box(c, c)),
    h('button', { onclick: async () => {
      const out = await post('make-step', { file: S.rel, n, capture: file, index, api: draft(key('api'), true) === true, checks: S.checks.filter((c) => draft(key(c), false) === true) });
      if (out) toast(`Added ${out.added} step(s) after step ${out.after}. A new run uses them.${out.hidden ? ' The call held a hidden value; edit the new step before the run.' : ''}`);
    } }, 'Add to step file'));
}

function pretty(call) {
  const tryJson = (text) => { try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; } };
  const head = (hs) => Object.entries(hs ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n');
  return [
    `${call.method} ${call.url}`, `window: ${call.window}   at: ${call.at}   ${call.ms} ms`, '',
    '— request headers —', head(call.requestHeaders),
    call.requestBody ? `\n— request body —\n${tryJson(call.requestBody)}` : '',
    `\n— answer: ${call.status ?? call.failure} —`, head(call.responseHeaders),
    call.responseBody ? `\n— answer body —\n${tryJson(call.responseBody)}` : '',
  ].join('\n');
}

function toolEntry(e) {
  const label = S.tools.find((t) => t.name === e.tool)?.label ?? e.tool;
  const net = (e.files ?? []).filter((f) => f.endsWith('.network.json'));
  return h('div', { class: 'note' }, h('b', {}, label), e.text ?? '', e.summary ?? '', shots(e.files), net.map((f) => callsView(f, e.n)));
}

function card(s) {
  const n = s.n;
  const tries = S.entries.filter((e) => e.kind === 'step' && e.n === n);
  const last = tries.at(-1);
  const tools = S.entries.filter((e) => e.kind === 'tool' && e.n === n);
  const running = S.live && S.running === n;
  const busy = S.running !== undefined || S.auto !== undefined;
  const waiting = S.pending && S.pending.n === n ? S.pending : undefined;
  const doers = [s.by, ...(s.then ?? [])].join(', then ');

  const send = (extra = {}) => post('step', { n, action: 'run', ...extra });
  const answerButtons = (go) => [
    h('button', { class: 'yes', onclick: () => go('yes') }, 'Yes'),
    h('button', { class: 'no', onclick: () => go('no') }, 'No'),
    h('button', { class: 'unsure', onclick: () => go('not sure') }, 'Not sure'),
  ];

  let act = [];
  if (S.live) {
    if (waiting) {
      const reply = (answer) => post('answer', { n, answer });
      act = waiting.kind === 'choice' ? [h('span', { class: 'expect' }, waiting.prompt), answerButtons(reply)]
        : waiting.kind === 'text' ? [field(`ans:${n}`, '', { placeholder: waiting.prompt, class: 'grow' }), h('button', { class: 'primary', onclick: () => { reply(draft(`ans:${n}`)); drafts.delete(`ans:${n}`); } }, 'Send')]
        : [h('button', { class: 'primary', onclick: () => reply('') }, 'Continue')];
    } else if (running) {
      act = [h('span', { class: 'muted' }, 'Running…')];
    } else {
      if (s.by === 'person' && s.ask) {
        act.push(field(`ans:${n}`, '', { placeholder: s.ask, class: 'grow' }),
          h('button', { class: 'primary', disabled: busy, onclick: () => { send({ text: draft(`ans:${n}`) }); drafts.delete(`ans:${n}`); } }, 'Save answer'));
      } else if (s.by === 'person') {
        act.push(answerButtons((answer) => (busy ? toast('Another step is running.') : send({ answer }))));
      } else {
        act.push(h('button', { class: 'primary', disabled: busy, onclick: () => send() }, last ? 'Retry' : 'Run'));
      }
      act.push(h('button', { disabled: busy, onclick: () => post('run-to', { n }) }, 'Run to here'), h('button', { disabled: busy, onclick: () => post('step', { n, action: 'skip' }) }, 'Skip'));
    }
  }

  const changeBox = () => {
    const withText = draft(`with:${n}`, JSON.stringify(s.with ?? {}, null, 2));
    const read = () => {
      try {
        return { by: draft(`by:${n}`, s.by), with: JSON.parse(draft(`with:${n}`, withText) || '{}') };
      } catch (e) {
        toast(`The values are not JSON: ${e.message}`);
        return undefined;
      }
    };
    return h('details', { open: opened.has(`chg:${n}`), ontoggle: (e) => (e.target.open ? opened.add(`chg:${n}`) : opened.delete(`chg:${n}`)) },
      h('summary', {}, 'Change the doer or the values'),
      h('div', { class: 'row' }, h('label', {}, 'Doer'),
        h('select', { onchange: (e) => drafts.set(`by:${n}`, e.target.value) }, S.doers.map((d) => h('option', { selected: d === draft(`by:${n}`, s.by) }, d)))),
      h('textarea', { 'data-key': `with:${n}`, oninput: (e) => drafts.set(`with:${n}`, e.target.value) }, withText),
      h('div', { class: 'row' },
        h('button', { disabled: !S.live || busy, onclick: () => { const c = read(); if (c) send(c); } }, 'Run once with these'),
        h('button', { onclick: async () => { const c = read(); if (c && (await post('save-step', { file: S.rel, n, ...c }))) toast('Saved to the step file. A new run uses the saved step.'); } }, 'Save to step file')));
  };

  const toolRow = () => {
    if (!S.live) return '';
    const texts = S.tools.filter((t) => t.kind !== 'switch');
    const switches = S.tools.filter((t) => t.kind === 'switch');
    return h('div', { class: 'row' },
      texts.length ? field(`tool:${n}`, '', { placeholder: 'note, or caption for a screenshot', class: 'grow' }) : '',
      texts.map((t) => h('button', { title: t.about, onclick: async () => { if (await post('tool', { tool: t.name, n, input: { text: draft(`tool:${n}`) } })) drafts.delete(`tool:${n}`); } }, t.label)),
      switches.map((t) => {
        const st = S.switches[t.name];
        return h('label', { style: 'min-width:0', title: t.about },
          h('input', { type: 'checkbox', checked: st?.run === true || (st?.steps ?? []).includes(n), disabled: st?.run === true, onchange: (e) => post('switch', { tool: t.name, n, on: e.target.checked }) }), ` ${t.label}`);
      }));
  };

  return h('section', { class: `card ${running ? 'running' : last?.outcome ?? ''}`, id: `step-${n}` },
    h('div', { class: 'num' }, n),
    h('div', {},
      h('div', { class: 'do' }, last?.do ?? s.do),
      h('div', {},
        h('span', { class: 'badge' }, doers),
        s.snippet ? h('span', { class: `badge ${s.missing ? 'fail' : ''}` }, s.missing ? `${s.snippet}: no such snippet` : s.snippet) : '',
        running ? h('span', { class: 'badge running' }, 'running') : '',
        last ? h('span', { class: `badge ${last.outcome}` }, `${last.outcome === 'not-sure' ? 'not sure' : last.outcome === 'skip' ? 'skipped' : last.outcome}${last.by !== last.planned ? ` by ${last.by}` : ''} · ${(last.ms / 1000).toFixed(1)} s`) : '',
        tries.length > 1 ? h('span', { class: 'badge' }, `${tries.length} tries`) : '',
        s.save ? h('span', { class: 'badge' }, `saves ${s.save}`) : ''),
      s.why ? h('div', { class: 'muted' }, `A person does this step because ${s.why}.`) : '',
      s.say ? h('div', { class: 'say' }, `“${s.say}”`) : '',
      s.by === 'person' && !waiting && (s.expect || !s.ask) ? h('div', { class: 'expect' }, s.expect ?? 'Did the step work?') : '',
      last?.error ? h('div', { class: 'error' }, last.error) : '',
      act.length ? h('div', { class: 'row' }, act) : '',
      toolRow(),
      shots(last?.evidence),
      tools.map(toolEntry),
      tries.length > 1 ? h('details', {}, h('summary', {}, 'Earlier tries'), tries.slice(0, -1).map((t) => h('div', {}, h('span', { class: `badge ${t.outcome}` }, `try ${t.attempt ?? ''}: ${t.outcome}`), t.error ? h('div', { class: 'error' }, t.error) : '', shots(t.evidence)))) : '',
      changeBox()));
}

function drawRun() {
  document.getElementById('title').textContent = S.file.name;
  document.title = `alice: ${S.file.name}`;
  put(root, 
    targetPanel(),
    controlPanel(),
    briefingPanel(),
    S.file.steps.map(card),
    S.lines.length ? h('section', { class: 'panel' }, h('h2', {}, 'Runner messages'), h('div', { class: 'log' }, S.lines.join('\n'))) : '',
  );
}

async function refreshRun() {
  const next = await get(`/api/state?file=${encodeURIComponent(fileParam)}`);
  const json = JSON.stringify(next);
  if (json === lastJson) return;
  const scrollTo = next.running !== undefined && next.running !== S?.running ? next.running : undefined;
  lastJson = json;
  S = next;
  if (!T || S.live) T = targetsFromState(S.targets);
  redraw(drawRun);
  if (scrollTo !== undefined) document.getElementById(`step-${scrollTo}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function listen(refresh) {
  const events = new EventSource('/api/events');
  events.onmessage = () => refresh().catch((e) => toast(e.message));
  refresh().catch((e) => (root.textContent = e.message));
}

if (document.body.dataset.page === 'library') listen(libraryPage);
else listen(refreshRun);
