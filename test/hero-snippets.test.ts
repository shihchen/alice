import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newSession, runner, Stub } from './stub.js';

const LOGIN = (next: string) => `
  <div id="login"><input data-testid="login-username-input"><input data-testid="login-password-input" style="display:none">
  <button data-testid="login-submit-button">Next</button><p data-testid="login-error" style="display:none">Unrecognized user name or password.</p></div>
  <script>
    const t = (id) => document.querySelector('[data-testid="' + id + '"]');
    t('login-submit-button').onclick = async () => {
      if (t('login-password-input').style.display === 'none') { t('login-username-input').style.display = 'none'; t('login-password-input').style.display = ''; return; }
      const r = await fetch('/api/directory/auth/login', { method: 'POST', body: JSON.stringify({ u: t('login-username-input').value, p: t('login-password-input').value }) });
      if (r.ok) location.href = '${next}'; else t('login-error').style.display = '';
    };
  </script>`;

const HERO = `
  <div id="calPane"></div><i class="scheduleColumn">a</i><i class="scheduleColumn">b</i><i class="scheduleColumn">c</i>
  <div class="curveDialog" id="os"><span class="confirmationText alert">Heads Up! Old computer</span><div onclick="document.getElementById('os').remove(); document.getElementById('cdk-overlay-1').style.display=''">OK</div></div>
  <div id="cdk-overlay-1" style="display:none"><h1 class="dialog-title">Select your working at clinic</h1>
    <div formcontrolname="selectedClinic" onclick="document.getElementById('options').style.display=''">pick</div>
    <button onclick="document.title = 'clinic ' + window.picked; document.getElementById('cdk-overlay-1').style.display='none'"><span>Confirm</span></button></div>
  <div id="options" style="display:none"><mat-option onclick="picked='north annex'"><span>North Annex</span></mat-option><mat-option onclick="picked='north'"><span>North</span></mat-option></div>`;

// The first two clicks on the section header change nothing, as when Hero rebuilds its menu.
const ADMIN = `
  <administration-menu><searchable-menu-category><div class="list-title" id="head">Practice information</div><div class="list-body" id="body" style="display:none"><span id="item">Curve Phones</span></div></searchable-menu-category></administration-menu>
  <div id="page"></div>
  <script>
    let clicks = 0;
    head.onclick = () => { if (++clicks > 1) document.getElementById('body').style.display = ''; };
    item.onclick = () => { page.innerHTML = '<mango-voice-administration-page><div class="page-heading"><h1>Curve Phones</h1></div><mango-voice-auto-reply></mango-voice-auto-reply><extension-administration><table><tr><td class="list-row-extensionNumber"> 101 </td></tr><tr><td class="list-row-extensionNumber">102</td></tr></table></extension-administration></mango-voice-administration-page>'; };
  </script>`;

const MFA = `<div data-testid="directory-mfa-page"><button data-testid="directory-mfa-submit-button">Email code</button><input data-testid="directory-mfa-code-input" style="display:none"><p data-testid="directory-mfa-error" style="display:none">Invalid verification code</p></div>
  <script>const t = (id) => document.querySelector('[data-testid="' + id + '"]');
  t('directory-mfa-submit-button').onclick = () => { const f = t('directory-mfa-code-input'); if (f.style.display === 'none') f.style.display = ''; else if (f.value === '000000') { f.style.display = 'none'; t('directory-mfa-error').textContent = 'Your session expired'; t('directory-mfa-error').style.display = ''; } else if (f.value === '123456') { f.style.display = 'none'; t('directory-mfa-error').style.display = 'none'; } else t('directory-mfa-error').style.display = ''; };</script>`;

const verifyPage = (good: boolean) => `<button data-testid="directory-verify-email-link-verify-button" onclick="document.querySelector('[data-testid=directory-verify-email-link-${good ? 'verified' : 'error'}]').style.display=''">Verify</button>
  <p data-testid="directory-verify-email-link-verified" style="display:none"> Your address is verified. </p><p data-testid="directory-verify-email-link-error" style="display:none">This link has expired.</p>`;

vi.setConfig({ testTimeout: 20_000 });

let stub: Stub;
const session = newSession();
const run = runner(session);

beforeAll(async () => {
  stub = await Stub.start((r) => {
    if (r.method === 'POST') return r.body.p === 'right' ? { json: {} } : { status: 401, json: { errorCode: 'incorrect_credentials' } };
    if (r.path === '/cheetah/practice') return { json: { ianaTimeZone: 'Pacific/Kiritimati' } };
    if (r.path === '/hero/') return { html: LOGIN('/landed/') };
    if (r.path === '/hero-mfa/') return { html: LOGIN('/mfa/') };
    if (r.path === '/landed/') return { html: HERO };
    if (r.path === '/admin/') return { html: ADMIN };
    if (r.path === '/profile/') return { html: `<div id="profileContainer"></div><script>profileContainer.textContent = location.hash</script>` };
    if (r.path === '/mfa/') return { html: MFA };
    if (r.path.startsWith('/verify')) return { html: verifyPage(r.path.endsWith('good')) };
    return { html: '' };
  });
});
afterAll(async () => {
  await session.close();
  await stub.stop();
});

describe('Hero and sign-in snippets', () => {
  it('signs in, closes the startup dialog and picks the clinic by its whole name', async () => {
    const out = await run('hero.signIn', { heroUrl: `${stub.url}/hero`, username: 'maria', password: 'right', clinic: 'North' });
    // Kiritimati is 14 hours ahead of UTC, so no test machine shares its clock.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Kiritimati', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    expect(out.value).toEqual({ closed: ['computer warning'], choseClinic: true, alreadySignedIn: false });
    expect(await (await session.page()).title()).toBe('clinic north');
    expect(stub.seen.find((s) => s.method === 'POST')!.body).toEqual({ u: 'maria', p: 'right' });
    expect((await run('hero.waitForSchedule')).value.columns).toBe(3);
    expect((await run('hero.keepPracticeTime')).value).toEqual({ timeZone: 'Pacific/Kiritimati', today });
    expect(await (await session.page()).evaluate(() => new Date().getTimezoneOffset())).toBe(-840);
  });

  it('takes a window that kept its sign-in, with no sign-in page shown', async () => {
    const out = await run('hero.signIn', { heroUrl: `${stub.url}/landed`, username: 'maria', password: 'right', clinic: 'North' });
    expect(out.value).toEqual({ closed: ['computer warning'], choseClinic: true, alreadySignedIn: true });
  });

  it('reports a refused sign-in with the page\'s words and without the password', async () => {
    const e = await run('hero.signIn', { heroUrl: `${stub.url}/hero`, username: 'maria', password: 'wrong-one' }).catch((x) => x);
    expect(e.message).toContain('status 401 (incorrect_credentials); the page shows: Unrecognized user name');
    expect(e.message).not.toContain('wrong-one');
  });

  it('carries a sign-in through the emailed code, and refuses a wrong code', async () => {
    await run('web.open', { url: `${stub.url}/hero-mfa/` });
    expect((await run('sso.signIn', { username: 'maria', password: 'right' })).value.needsCode).toBe(true);
    await run('sso.requestEmailCode');
    await expect(run('sso.enterCode', { code: '999999' })).rejects.toThrow('Invalid verification code');
    await run('sso.enterCode', { code: 123456 });
    await run('web.open', { url: `${stub.url}/mfa/` });
    await run('sso.requestEmailCode');
    await expect(run('sso.enterCode', { code: '000000' })).rejects.toThrow('Your session expired');
  });

  it('tells hero.signIn users about the code page', async () => {
    await expect(run('hero.signIn', { heroUrl: `${stub.url}/hero-mfa`, username: 'maria', password: 'right' })).rejects.toThrow('asks for a 2-factor code');
  });

  it('opens the phone administration page after Hero rebuilds its menu, and reads the page', async () => {
    expect((await run('hero.openPhoneAdministration', { heroUrl: `${stub.url}/admin/`, menuLabel: 'Curve Phones' })).value.heading).toBe('Curve Phones');
    expect((await run('hero.readPhoneAdministration')).value).toEqual({ heading: 'Curve Phones', mangoConfiguration: false, extensionSection: true, autoReply: true, extensions: ['101', '102'] });
  });

  it('verifies an email link and reports an expired one', async () => {
    expect((await run('sso.verifyEmail', { url: `${stub.url}/verify/good` })).value.message).toBe('Your address is verified.');
    await expect(run('sso.verifyEmail', { url: `${stub.url}/verify/old` })).rejects.toThrow('This link has expired.');
    const e = await run('sso.verifyEmail', { as: 'bad', url: 'http://127.0.0.1:9/verify?token=abc' }).catch((x) => x);
    expect(e.message).toContain('could not open the verification link');
    expect(e.message).not.toContain('abc');
  });

  it('gives up on a dialog whose OK button is covered', async () => {
    await run('web.open', { url: `${stub.url}/landed/` });
    await (await session.page()).evaluate(`document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0;z-index:9"></div>')`);
    expect((await run('hero.closeDialogs')).value.closed).toEqual([]);
  });

  it('loads a second patient profile afresh', async () => {
    const page = await session.page();
    await run('hero.openPatientProfile', { heroUrl: `${stub.url}/profile`, patientId: 7 });
    expect(await page.locator('#profileContainer').innerText()).toBe('#/main/patient/profile/7');
    await run('hero.openPatientProfile', { heroUrl: `${stub.url}/profile`, patientId: '8' });
    expect(await page.locator('#profileContainer').innerText()).toBe('#/main/patient/profile/8');
  });

  it('never opens a refused tenant', async () => {
    const { loadSettings } = await import('../src/settings.js');
    const refused = loadSettings().refusedTenants[0];
    await expect(run('hero.signIn', { heroUrl: `https://${refused}.example/`, username: 'a', password: 'b' })).rejects.toThrow('never opens');
    await expect(run('sso.verifyEmail', { url: `https://${refused}.example/` })).rejects.toThrow('never opens');
  });
});
