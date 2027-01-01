import type { Page } from 'playwright';
import { allowed, snippet, text } from './registry.js';
import { answerTo, at, firstShown, ms, need, pageOf, shows, word } from './page.js';

const LOGIN_PATH = '/api/directory/auth/login';
const REFUSALS = ['incorrect_credentials', 'inactive_user', 'locked_user', 'mfa_email_send_failure'];

// SsoLoginPage.cs, SubmitCredentialsAndWaitForDismissAsync
export async function submitCredentials(page: Page, username: string, password: string): Promise<void> {
  const name = at(page, 'login-username-input'); // SsoLoginPage.cs UsernameInputLocator
  await need(name, 60_000, 'the Curve sign-in page did not show its username field within 60 seconds');
  await name.fill(username);
  await at(page, 'login-submit-button').click(); // SsoLoginPage.cs NextButtonLocator
  await at(page, 'login-password-input').fill(password); // SsoLoginPage.cs PasswordInputLocator
  // The username field is already hidden on the password step, so only the server's reply tells a refusal from a sign-in.
  const [reply] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes(LOGIN_PATH), { timeout: 30_000 }),
    at(page, 'login-submit-button').click(),
  ]).catch(() => {
    throw new Error('the Curve sign-in page sent no sign-in request, or got no answer, within 30 seconds');
  });
  const status = reply.status();
  const code = status === 401 ? await reply.json().then((b) => String(b?.errorCode ?? ''), () => '') : '';
  if (status === 400 || status >= 500 || REFUSALS.includes(code)) {
    const error = at(page, 'login-error'); // SsoLoginPage.cs LoginErrorLocator
    const shown = (await shows(error, 10_000)) ? (await error.innerText()).trim() : 'no error text';
    throw new Error(`Curve Directory refused the sign-in with status ${status}${code ? ` (${code})` : ''}; the page shows: ${shown}`);
  }
}

snippet('sso.signIn', 'Type a username and password on the Curve sign-in page that the window shows. with: username, password, as. saves: needsCode (true when the page then asks for an emailed code). unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await submitCredentials(page, text(args, 'username'), text(args, 'password'));
  const mfa = at(page, 'directory-mfa-page'); // SsoMfaPage.cs PageLocator
  const left = at(page, 'login-password-input').waitFor({ state: 'hidden', timeout: 30_000 }).then(() => true, () => false);
  if (!(await left)) throw new Error('the Curve sign-in page still shows the password field 30 seconds after the sign-in');
  return { value: { needsCode: await shows(mfa, 3_000) } };
});

snippet('sso.requestEmailCode', 'Press "Email code" on the 2-factor page and wait for the code field. with: as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  await need(at(page, 'directory-mfa-page'), 15_000, 'the window does not show the 2-factor page');
  await at(page, 'directory-mfa-submit-button').click(); // SsoMfaPage.cs ClickEmailCodeAsync
  // The field renders only after the server accepts the request for a code.
  await need(at(page, 'directory-mfa-code-input'), 15_000, 'the 2-factor page never showed the code field, so the server sent no code');
});

snippet('sso.enterCode', 'Type the emailed code on the 2-factor page and press Confirm. with: code, as. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const field = at(page, 'directory-mfa-code-input'); // SsoMfaPage.cs CodeInputLocator
  await need(field, 15_000, 'the window shows no code field');
  await field.fill(word(args, 'code'));
  const error = at(page, 'directory-mfa-error'); // SsoMfaPage.cs ErrorLocator
  const press = () => at(page, 'directory-mfa-submit-button').click(); // SsoMfaPage.cs ClickConfirmCodeAsync
  // An expired session takes the field away and shows the error, so the error is asked first and the page must be gone too.
  const outcome = await answerTo(page, press, { refused: () => error.isVisible(), in: async () => (await field.isHidden()) && !(await error.isVisible()) }, 30_000);
  if (outcome === 'refused') throw new Error(`the 2-factor page refused the code: ${(await error.innerText()).trim()}`);
  if (outcome === '') throw new Error('the 2-factor page neither accepted nor refused the code within 30 seconds');
});

snippet('sso.verifyEmail', 'Open the link from a verification email and press Verify. with: url, as, timeoutMs (30000). saves: message. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const timeout = ms(args, 30_000);
  const url = allowed(text(args, 'url'));
  // Playwright's own message quotes the whole link, and the link holds the token.
  await page.goto(url).catch((e: Error) => {
    throw new Error(`the window could not open the verification link: ${/net::\w+/.exec(e.message)?.[0] ?? 'the page did not load'}`);
  });
  const verify = at(page, 'directory-verify-email-link-verify-button'); // SsoVerifyEmailLinkPage.cs VerifyButtonLocator
  const error = at(page, 'directory-verify-email-link-error'); // SsoVerifyEmailLinkPage.cs ErrorLocator
  const verified = at(page, 'directory-verify-email-link-verified'); // SsoVerifyEmailLinkPage.cs VerifiedLocator
  const refuse = async (when: string): Promise<never> => {
    const words = (await error.isVisible()) ? (await error.innerText()).trim() : 'no error text';
    throw new Error(`the verification page ${when}: ${words}`);
  };
  if ((await firstShown([verify, error], timeout)) !== verify) await refuse('offered no Verify button');
  await verify.click();
  if ((await firstShown([verified, error], timeout)) !== verified) await refuse('did not confirm the address');
  return { value: { message: (await verified.innerText()).trim() } };
});
