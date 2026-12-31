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

## Step file format

```yaml
name: Front desk books a returning family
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
- Alice reads `needs:` and `covers:` and does not act on them yet.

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

## Tests

```bash
npm test
```
