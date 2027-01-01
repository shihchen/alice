# alice

Alice runs hybrid tests. A hybrid test is a step file: a list of steps, where a script, a person or
the Explorer does each step.

## Terms

- **Step file**: a YAML file in `steps/` that lists the steps of one test.
- **Doer**: who does a step. `script` runs a snippet, `person` asks the tester, and `explorer` hands
  the step to Claude driving a browser or a phone. The `alice` command attaches no Explorer yet, so
  an `explorer` step fails there and the run moves on to the step's next doer under `then:`.
- **Snippet**: one small script that does one step, such as `web.open`.
- **Run log**: the file `run.jsonl` that alice writes during a run, one line per finished step.
- **Evidence**: the screenshot or the API answer that alice saves for each step.

## Set up

```bash
npm install
npx playwright install chromium
npm run build
npm link        # makes the `alice` command available
```

## The run page

```bash
alice serve                 # then open http://localhost:4600
alice serve --lan           # other machines open the page too, each with a one-time code from this terminal
```

The run page lists every step file with its tags, and runs one step file at a time. A click on a
tag keeps the step files with that tag; the filter box takes `tag:phone` beside any other word. `alice serve` keeps the test
windows open between clicks, so each step continues where the step before stopped.

- **Targets** sit at the top: the browser tenant, one row per mobile device (emulator number, serial
  number or Simulator id) and any other named value. Steps read them as `{{target.tenant}}`,
  `{{target.heroUrl}}`, `{{target.suntoryUrl}}`, `{{target.ssoUrl}}` and `{{target.phone1.id}}`.
  Alice builds the three addresses from the tenant name, and each address can be typed over. A step
  file says what a run needs with `needs: { browser: 1, mobile: 2 }`, and the run starts only when
  every needed target is filled. A live tenant (`liveTenants` in the settings, `waynedental` by
  default) shows a red LIVE mark and asks for a yes. Alice never runs against `hendersondental`.
- **Each step is a card** with Run or Retry, Run to here and Skip. A `person` step shows its `say:`
  line in large type and Yes, No and Not sure. "Change the doer or the values" runs one try with
  another doer or other `with:` values, and "Save to step file" writes them into the YAML.
- **Step tools** sit on each card. Note saves a note on the step. Screenshot saves an extra
  screenshot of every test window, with the text as its caption. Network records the API calls of
  the test windows during the step, requests and answers with bodies; the switch beside Run all
  records every step. A step file turns a tool on with `tools: [network]`.
- **Test briefing** sits beside End run, and beside Start run once a run exists. The button shows the
  run as a short text for a Jira card: the expected behavior (the step file's `name:`), the result,
  and one line per step with PASS, FAIL or NOT RUN. Copy puts the text on the clipboard.
  `alice briefing steps/x.yaml` prints the same text for the last run.
- **A captured call becomes a step**: open a call under "Show the calls", tick "API step" or any
  security check, and press "Add to step file". Alice writes the new steps after the current step
  and replaces the run's own values with `{{names}}`.
- Alice replaces the values of `Authorization`, `Cookie`, `Set-Cookie` and `DPoP` headers, every
  token-shaped text, and every JSON or form value whose name says token, secret or password with
  `[hidden]` before a capture or an API answer reaches the disk.

`~/.alice/settings.yaml` holds your own defaults:

```yaml
port: 4600
tools: [note, screenshot, network]   # the step tools that the run page shows
liveTenants: [waynedental]
network:
  types: [xhr, fetch]                # add "document" to record page loads too
  include: []                        # record only addresses that contain one of these texts
  bodies: true
```

## Commands

```bash
alice run steps/demo-example-page.yaml           # full speed, visible browser
alice run steps/demo-example-page.yaml --step    # wait for Enter before each script or explorer step
alice run steps/demo-example-page.yaml --slow    # pause after each step (--pause 1500)
alice run steps/demo-example-page.yaml --from 4  # resume at step 4 with the saved values
alice check steps/demo-example-page.yaml         # list the steps, report problems, run nothing
alice list                                       # every step file with its last result
alice snippets                                   # the snippets a script step can name
```

A run with only `script` and `person` steps makes no AI call.

## Commands for a step file writer

```bash
alice brief                          # one page: step keys, snippets with what each takes and saves, tags in use, step files
alice check --strict steps/x.yaml    # the parser's checks plus the writer's rules
alice publish steps/x.yaml           # strict check, save the file alone to git, push, print the report lines
```

The strict check wants tags, a `why:` on each person step and the tag `sandbox-only` beside a
security step. The strict check refuses a tenant name from the settings, a Curve address, an
emulator number or iPhone id, a written password or token, `live: allowed`, and a `{{name}}` that
no earlier step saves. `alice publish --no-push` keeps the new git entry on this machine.

## Step file format

```yaml
name: Front desk books a returning family
tags: [scheduler, family, api]      # the library and "alice list --tag" search by these
needs:
  env: qa-instance
  data: garcia-household
covers: [MOBILE-414]
steps:
  - do: Create a patient
    by: script
    api: http.request          # "api" and "snippet" mean the same
    with:
      url: https://example.test/patients
      method: post
      body: { firstName: Maria }
      expectStatus: 201
    save: patient              # later steps read {{patient.body.id}}

  - do: Open the patient's account
    by: script
    snippet: web.open
    with:
      url: "https://example.test/patients/{{patient.body.id}}"
    then: [explorer, person]   # who tries next when the snippet fails

  - do: Call the clinic from the real phone
    by: person
    say: "Hi, this is Maria. I need a cleaning."
    expect: Did the clinic's phone ring?
```

- A `person` step carries `why:`, the reason no script can do the step, such as "needs ears on a real
  phone". `alice check` and `alice list` then say whether a test needs a person or suits automation.
- A `person` step with `ask:` and `save:` takes a typed answer, such as a seat name, and hands the
  answer to later steps.
- alice hides a typed answer from the run log and from every step title when the `save:` name or
  the `ask:` text says the answer is a secret (password, passcode, token, secret, code, PIN). The
  later steps of the same run still read the answer; a resumed run asks the person again.
- A step that names a live tenant in its own text makes the run live, so alice asks before the
  run starts. A step that names a refused tenant stops the run.
- A `person` step shows the `say:` line and asks the `expect:` question. The tester answers yes, no
  or not sure. Ctrl-C at the question ends the run as failed.
- A failed step stops the run, because later steps build on earlier ones. `--from <n>` resumes.
  A resumed run starts a new browser window with the saved sign-in, so resume at a step that opens
  its own page.
- Alice keeps one browser profile per window name under `~/.alice/profiles/`, and saves each
  window's cookies in `<name>.cookies.json` beside the profile when the run ends, so a sign-in
  survives from run to run until the server ends the session. `--fresh` deletes both before the run.
- A run passes when every step passed. A "not sure" answer keeps the run going and leaves the run
  unpassed.
- Alice checks `needs: { browser, mobile }` against the targets before a run starts. Alice reads
  `covers:` and the other `needs:` lines and shows them in the library.
- `alice run` takes the targets as `--tenant <name>` and `--target <name>=<value>`. On a live tenant
  `alice run` asks for a typed yes, or takes `--confirm-live`.

## API steps

```yaml
  - do: The seat list holds seat 1001
    by: script
    api: http.request
    with:
      url: "{{target.suntoryUrl}}api/seats"
      auth: window main          # send the request with the sign-in cookies of that test window
    expect:
      status: 200
      json: { "0.extension": "1001" }     # a dotted path into the answer; "*" means any value
      header: { content-type: application/json }
    save: seats
```

`auth: client admin` sends the token that an earlier `oauth.clientToken` step kept under the name
`admin`. That snippet signs in as a client with the client's own secret, read from `{{env.NAME}}` or
from AWS Secrets Manager with `awsSecret: { id, key, profile, region }`, and keeps the token in
memory only. `make.name` gives a run its own name for a record that the run creates.

Alice reports each failed check by name. An API step needs no password in the step file, because
`auth: window <name>` borrows the sign-in that a person or a script made in that window.

## Shell steps

`shell.run` runs one command in bash on the machine that runs alice.

```yaml
  - do: The CronJob runs at 08:00 UTC
    by: script
    snippet: shell.run
    with:
      command: kubectl -n "$SPACE" get cronjob nightly -o json
      env: { SPACE: "{{space}}" }          # a value reaches the command as "$SPACE"
      timeoutMs: 20000                     # 60000 when left out
    expect:
      exitCode: 0                          # the default; a list such as [0, 1] also works
      json: { spec.schedule: "0 8 * * *" }
      text: nightly                        # a text that stdout holds
    save: cron                             # later steps read {{cron.stdout}} or {{cron.json.spec.schedule}}
```

- Write `"$NAME"` in double quotes. Never use a value in `$(( ))` or in a `[[ ]]` number test, where bash
  can run what the value holds.
- Alice refuses a `{{name}}` inside `command:`, because a typed value could change the command.
  A Go template such as `docker ps --format '{{.Names}}'` meets the same refusal; use `json` output.
- A failed part of a pipeline fails the step, so `grep` with no hit fails it. Alice stops a command
  at the timeout, or at 1 MB of output. A child started with `setsid`, or one in the background with
  its output sent elsewhere, can outlive the step.
- The command has no terminal to type into, so a `sudo` that wants a password fails. Keep a command
  that asks for anything as a `person` step.
- The command gets alice's own environment, such as `AWS_PROFILE`. Alice hides
  values named token, secret or password, known key shapes, every Kubernetes Secret and the values of
  secret-named variables in the saved output. No rule finds every secret, so never print one.
- On a live tenant alice runs no command unless the step says `live: allowed` under `with:`. Alice
  refuses a command whose text or values name `hendersondental`, and cannot see a tenant that the
  command reaches without naming.
- The run page never changes the values of a shell step, so edit the step file. On `alice serve --lan`
  another machine can still press Run on a shell step that a step file holds.

## Security steps

A security step sends a call that the server must refuse, and passes when the server refuses.

```yaml
  - do: The seat list refuses a caller with no sign-in
    by: script
    security: no-token
    with: { url: "{{target.suntoryUrl}}api/seats" }
```

| Check | What alice sends | Passes when |
|---|---|---|
| `no-token` | the call with no sign-in | 401, or a redirect to the sign-in page |
| `other-user` | the call with the sign-in of the window named by `as:` | 403 or 404 |
| `other-tenant` | the call with `otherTenant:` in place of the run's tenant, in the path and the body | 403 or 404 |
| `headers` | the call as written | the answer carries the headers under `expect: { header: }` |
| `cookie-flags` | nothing; alice reads the window's cookies for the address | each cookie carries Secure, HttpOnly and SameSite Lax or Strict |
| `plain-http` | the address over `http://` | no connection, a redirect to `https://`, or 400, 403, 404 or 426 |
| `bad-token` | the call with the kept client token (`auth: client <name>`) and a changed signature | 401 |
| `dpop.missing` | a token renewal with no DPoP proof | 400 and no new access token |
| `dpop.wrong-key` | a renewal with a proof from another key | 400 and no new access token |
| `dpop.replayed` | a renewal with the proof of the last passed renewal | 400 and no new access token |
| `dpop.old-proof`, `dpop.wrong-address` | a renewal with a proof dated one hour ago, or made for another address | 400 and no new access token |

`expect:` on a security step replaces the default, for example `expect: { status: [401, 403] }`, or
`expect: { status: 400, error: invalid_dpop_proof }` on a `dpop.*` check.

The `dpop.*` checks work on a sign-in that the snippet `dpop.signIn` makes: it opens the sign-in
page for the mobile client in a test window, reads the code off the redirect to the app's address,
and trades the code for tokens with a key that alice makes. Alice keeps the key and the tokens in
memory only. `dpop.readToken` then checks that the access token names that key (`bound: true`).
`steps/dpop-renewal-refusals.yaml` is the worked example for PHONE-515 and PHONE-517.

On a live tenant alice sends a security step only as GET, unless the step says `live: allowed`
under `with:`. An address that names a live tenant counts as live in every run. Run attack step
files on a sandbox QA instance. Chromium itself cannot reach a refused tenant's servers from a test
window.

## Your own snippets, checks and step tools

A `.mjs` file in `~/.alice/snippets/`, `~/.alice/tools/` or `snippets/local/` adds to alice with no
change to alice itself:

```js
export default (alice) => {
  alice.snippet('mine.seatCount', 'Count the seats. with: url', async (ctx, args) => {
    const reply = await alice.send(ctx, { url: alice.text(args, 'url'), auth: 'window main' });
    return { value: reply.json.length };
  });
  alice.securityCheck('mine.no-debug-header', 'The answer hides the server version. with: url', async (ctx, args) => {
    const reply = await alice.send(ctx, alice.requestOf(args));
    if (reply.headers['x-powered-by']) throw new Error(`the answer names ${reply.headers['x-powered-by']}`);
  });
  alice.tool({ name: 'title', label: 'Title', about: 'Save the page title on this step.', kind: 'button',
    run: async ({ live }) => ({ text: await (await live.session.page()).title() }) });
};
```

`alice snippets` lists yours beside the built-in ones, and the run page shows a new step tool as a
button on every card. A tool of kind `switch` records around a step with `beforeStep` and `afterStep`.

## Where a run saves its results

`runs/<step file>/<time>/` holds `run.jsonl` and the evidence of each step. A step gets a screenshot,
such as `step-003.png`, whenever a browser page is open. An API step also gets its answer as text,
such as `step-004.txt`. A `person` step with no page open gets no file.

Git ignores `runs/`, because a run log holds the values that steps saved and an API answer can hold
private data. Alice keeps request headers out of the answer text, and replaces the values a step
sent with `[hidden]` in error messages; addresses, selectors, seat names and the like stay readable
(the list is `PLAIN_KEYS` in `src/runner.ts`).

## Logins

A step reads a login from the machine's environment with `{{env.NAME}}`, for example
`password: "{{env.ALICE_PASSWORD}}"`. Alice reads the value at the moment of use and never saves
it. `alice check` refuses an environment value inside a `do:` sentence, because the run log keeps
that sentence.

## Two browsers

A snippet takes `as: <name>` under `with:`. Each name gets its own browser window with its own
sign-in, so `as: caller` and `as: callee` hold two phone seats in one run. A step's screenshots are
named per window, such as `step-006.caller.png`.

`web.copySignIn` with `from: main` and `as: callee` copies the sign-in cookies of one window into
another, so a person signs in once and both windows hold the same Curve user.

## Adding a snippet

Add a file under `src/snippets/`, call `snippet(name, about, run)`, and import the file in
`src/snippets/index.ts`. A snippet throws an error to fail its step and returns `{ value }` to hand
a value to `save:`.

## Sync between machines

`~/.claude/lib/sync-alice.sh` keeps this repo the same on the Mac, the Hyper-V VM and the WSL
laptop. After a Claude turn that changed a file here, the Stop hook checks that alice builds,
saves the change to `main`, pushes, and asks the other two machines to pull and rebuild `dist/`. Run the script by hand after an edit
made outside a Claude session.

## Tests

```bash
npm test
```
