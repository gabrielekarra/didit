# didit

**Your coding agent says "done". didit checks.**

<p align="center">
  <img src="docs/demo.svg" alt="Terminal: npm test passes with 4 tests, then didit check reports two assertions that always pass, a test.only, a new dependency, a debug leftover and a file the agent said it changed but did not." width="780">
</p>

<p align="center"><sub>A small staged example with real output. Rebuild it yourself: <code>docs/demo/setup.sh</code></sub></p>

All four tests pass. didit still blocks the change: two assertions that can't fail, a `.only` that hides the other tests, a dependency nobody asked for, a debug leftover, and a file the agent says it edited but never touched. That was the model-free part, and in this example it took under a second.

## Try it

In a git repository, on a branch with changes:

```
npx github:gabrielekarra/didit init     # once: detects your test command
npx github:gabrielekarra/didit check    # compares with main/develop, runs your tests, looks for the tricks above
```

No model, no account. `check` exits with 1 when something blocks, so it also works as a pre-commit hook.

The checks on what the agent *says* (a file it says it edited, a command it says it ran) need its closing block: the hook reads it from the session, or pass it with `--receipt-file`.

## The full review

`check` is the cheap half. The full review adds reviewers that read your request and your code, and every change gets three questions answered:

1. **Does it do what you asked?** Every line of the agent's summary is checked against the diff.
2. **Would the tests catch a real bug?** didit runs your tests, looks for tests that can't fail, and can break the new code on purpose to see if anyone notices.
3. **Is it the smallest change that fits your codebase?** No scope creep, no one-use abstractions, no second way of doing what the repo already does.

Problems go back to the agent, which fixes them and tries again. You get a short, plain report. An example (illustrative: the reviewer findings and the cost line are not from a measured run):

```
✅ I did:                                          ← the agent's closing block
- Added a 5-attempts-per-minute login limit (auth/rateLimit.js)
- Showed "Too many attempts" in the form (LoginForm.vue)
🧪 I tested:
- `npm run test:unit` → 214 passed
➡️ Next step:
- Try a wrong password 6 times
```

```
I checked: request, bugs, tests, simplicity, automatic checks      ← didit's answer

I found:
- ✅ Added a 5-attempts-per-minute login limit (auth/rateLimit.js)
- ✅ `npm run test:unit` was run after the last change
- ❌ "Showed 'Too many attempts' in the form (LoginForm.vue)": LoginForm.vue was not changed [5f6f5]
- ❌ Assertion that always passes: `expect(limiter).toBe(limiter)` — test/rateLimit.test.js:14 [a5ef1]
- ⚠️ New dependency: rate-limiter-flexible. Is it really needed, or does the project already have something for this? [09f5d]
- 🔹 Debug leftover: `console.log(attempts)` — auth/rateLimit.js:22 [e4d36]

Next step:
- Fix the ❌ items, then close again with the final block: didit will check again on its own.

Review: 6 agents, 1m 52s, ~$0.41 · `npm run test:unit` run by didit: passes
```

Everything runs locally: no CI, no GitHub app, no extra service. It works with Claude Code, Codex CLI, Gemini CLI, Cursor and opencode, and the reviewers run on your own login.

## How it works

1. At the start of a session, the agent gets the rules: smallest change, reuse existing patterns, honest tests. It also learns the closing block (`✅ I did` / `🧪 I tested` / `➡️ Next step`).
2. When the agent ends a task with that block, a Claude Code `Stop` hook starts didit. A reply without the block (a question, an answer) is left alone.
3. didit snapshots your working tree (committed and uncommitted changes, compared with the base branch) without touching your index. Then it runs:
   - **automatic checks**: `.only`, skipped or deleted tests, assertions that always pass, weakened assertions, expected values bent to fit the code, new dependencies, debug leftovers, files the agent says it changed but didn't, commands it says it ran but didn't (or ran before its last edit, or that failed);
   - **your test command**, run by didit itself;
   - **one reviewer per scope**, each a separate `claude -p` process with a clean context and read-only tools (`Read`, `Grep`, `Glob`), all in parallel;
   - **a verification pass**: another reviewer tries to prove each finding wrong, and whatever doesn't hold up is dropped.
4. If anything blocks, the report goes back to the agent, which fixes it and closes again. didit reviews the new state, checks which previous findings are really fixed, and stops after `maxRounds` (default 3).

### The reviewers

| Scope | Question |
|---|---|
| `request` | Did the change do what the user asked? Each "done" item gets a verdict; scope creep is reported. |
| `core` | Real bugs in the changed code, including callers it breaks. Every finding needs a concrete scenario. |
| `tests` | If the new code were broken, would a test turn red? Wiring, tautologies, unasserted mocks, missing regression tests. |
| `simplicity` | Smallest change that fits the codebase. Pattern findings must cite an existing example as `file:line`; "simplify" findings must include the shorter version. Never blocks. |
| `risk` | Only when the change touches migrations, API contracts, infra/config, auth, or deletes code: is it reversible, compatible, documented? |
| `previous` | Only from round 2: are the earlier findings really fixed (not hidden by deleting a test)? |

The reviewers read your `CLAUDE.md`, `AGENTS.md`, `.github/copilot-instructions.md`, `CONTRIBUTING.md` and `.didit/rules.md`, so your project's rules become review criteria.

## Install

**Claude Code plugin** (hooks, `/didit:review`, and the skill):

```
/plugin marketplace add gabrielekarra/didit
/plugin install didit@didit
```

or, from a local checkout: `git clone https://github.com/gabrielekarra/didit` and `claude --plugin-dir ./didit`.

**doneit, the Claude directory edition.** The Claude plugin directory accepts only plugins made of instructions from organizations that are not verified, so it cannot take hooks or scripts. [`plugins/doneit`](plugins/doneit) is the same review written as instructions for Claude: the closing block (I did / I tested / Next step), `/doneit:review` with independent read-only reviewers, and a hand-made deep mode. It runs when you ask, not automatically at the end of every task, and it has no mutation runner or other review engines. The full didit above stays the one to use for those.

**CLI** (for manual reviews, pre-commit and other agents). It needs Node 18+ and has no dependencies:

```
npm install -g didit      # once published; until then: git clone https://github.com/gabrielekarra/didit && cd didit && npm link
```

Then, in your repository:

```
didit init
```

`didit init` writes `.didit/config.json` with your test command detected (npm/pnpm/yarn/bun scripts, pytest, Maven, Gradle, Go, Cargo). It also makes sure `.didit/.state/` never shows up in git. Commit `.didit/config.json` and `.didit/rules.md`.

## Use

- **Automatically:** work with Claude Code as usual. When the agent finishes a task, didit reviews it.
- **By hand, inside Claude Code:** `/didit:review` or `/didit:review --deep`. Free text after the command is treated as the request: `/didit:review the export must include archived rows`.
- **From the terminal:**

```
didit review                  # full review of base branch → working tree
didit review --deep           # + regression check and mutation testing
didit check                   # automatic checks only, no model: fast, good for pre-commit
didit dismiss a5ef1 "intended: the fixture is the expected value"
didit rules >> AGENTS.md      # give the same rules to another agent
```

`didit review` exits with 1 when something blocks, so it works in scripts and git hooks.

## Deep mode

Slower checks that run your tests in throwaway git worktrees. Your working tree and your index are never touched.

- **Regression check** (for bugfixes, detected from the request in several languages, or forced with `--bugfix`): the new or changed tests must **fail on the base commit** and **pass with the change**. A "regression test" that also passes without the fix is reported as ❌.
- **Mutation testing on the changed lines only:** didit flips operators (`<` → `<=`, `&&` → `||`, `true` → `false`, `+` → `-`, …) and removes call statements, one at a time, then runs the tests. Each mutant that survives becomes a finding: "If I change `<` to `<=`, no test turns red — src/limit.js:5". Strings, comments, arrows and generics are left alone.

Turn it on per run with `--deep`, or always with `"deep": { "enabled": true }`.

## Languages

didit answers in the language of your request: Italian requests get Italian reports. Built-in labels: English, Italian, Spanish, French, German, Portuguese. Any other language works too: the reviewers write in it, and you can add labels with `"labels": { "ja": { "done": "やったこと", … } }`.

didit finds the closing block by its emoji (`✅` `🧪` `➡️`), by a hidden marker (`<!-- didit:done -->`), or by the label in any built-in language. Parsing never depends on the language the agent writes in. Finding ids don't depend on it either, so a dismissal still works if the language changes.

## Configuration

`.didit/config.json` (every key is optional):

```jsonc
{
  "base": "auto",                 // branch or commit to compare with; auto = closest of develop/main/master/trunk
  "language": "auto",             // or "it", "en", …
  "testCommand": "npm run test:unit",
  "scopes": ["request", "core", "tests", "simplicity", "risk", "previous"],
  "models": { "default": "sonnet", "core": "opus", "verify": "sonnet" },
  "blockOn": ["blocker"],         // add "evaluate" to also send ⚠️ items back to the agent
  "maxRounds": 3,
  "verify": true,                 // the pass that tries to disprove each finding
  "concurrency": 5,
  "hook": { "enabled": true },
  "timeouts": { "reviewerSeconds": 900, "testSeconds": 600 },
  "deep": {
    "enabled": false,
    "regressionCommand": "npx vitest run {files}",
    "mutationCommand": null,      // defaults to testCommand; a faster subset helps
    "maxMutants": 20,
    "maxSeconds": 900,
    "linkPaths": ["node_modules", ".venv", "venv", "vendor"]
  },
  "projectDocs": ["CLAUDE.md", "AGENTS.md", ".github/copilot-instructions.md", "CONTRIBUTING.md"],
  "engine": { "type": "claude", "extraArgs": [] },
  "labels": {}
}
```

### Your own reviewers

Add a Markdown file to `.didit/scopes/` and it runs as one more reviewer. A file with the name of a built-in scope replaces that scope.

```markdown
---
name: i18n
title: user-facing text is translated
label: translations
---
Every new user-facing string must go through the translation helper and exist in both `it` and `en`.
```

### Rules and dismissals

`.didit/rules.md` is plain text that every reviewer reads: write rules like "Do not report missing JSDoc". `didit dismiss <id> [reason]` adds a line there. Automatic findings with that id disappear, and the reviewers read the reason.

## Other agents

didit plugs into the end-of-turn hook of other coding agents too. One command per agent, in your repository:

```
didit install codex       # .codex/hooks.json
didit install gemini      # .gemini/settings.json
didit install cursor      # .cursor/hooks.json + .cursor/rules/didit.mdc
didit install opencode    # .opencode/plugins/didit.js + a didit section in AGENTS.md
```

`didit install` merges with the hooks you already have and replaces only its own entries, so running it again is safe. A config file it cannot parse (for example a `settings.json` with comments) is left untouched, with a note. Commit the files so the whole team gets the review. Install didit on PATH first (`npm link` in a checkout, or the npm package); otherwise the config points to your local checkout and works only on your machine.

| Agent | When didit runs | Findings go back to the agent | Report shown to you | Where the request comes from |
|---|---|---|---|---|
| Claude Code (plugin) | `Stop` | ✅ | ✅ | session transcript |
| Codex CLI | `Stop` | ✅ | ✅ | `UserPromptSubmit` + session file |
| Gemini CLI | `AfterAgent` | ✅ (retry turn) | ✅ | the turn's prompt |
| Cursor | `stop` | ✅ (follow-up message) | `didit last` | `beforeSubmitPrompt` |
| opencode | `session.idle` (plugin) | ✅ | ✅ (in the session) | session messages |

Each agent gets the same working rules and closing block: through its session-start hook (Codex, Gemini CLI), a Cursor rule, or a section in `AGENTS.md` (opencode). For any other agent, `didit rules >> AGENTS.md` plus `didit review` (with `--task` or `--task-file`) does the same by hand.

`didit last` prints the last review, whichever agent triggered it.

### Reviewers on another CLI

The reviewers themselves can run on another agent's CLI, read-only:

```jsonc
"engine": { "type": "codex" }                              // codex exec --sandbox read-only
"engine": { "type": "gemini", "model": "gemini-2.5-pro" }  // gemini --approval-mode plan
"engine": { "type": "command", "command": ["my-agent", "--read-only", "-"] }
```

`engine.model` picks one model for every reviewer (the `models` map uses Claude model names). A command engine gets the prompt on stdin, with the JSON schema of the answer at the end. didit takes the JSON out of whatever the command prints, or out of `{outputFile}` if the command uses that placeholder. Other placeholders: `{promptFile}`, `{schemaFile}`, `{model}`.

## Safety

- Reviewers are separate processes with read-only tools: `--tools Read,Grep,Glob`, plus `--restricted` where the Claude Code version supports it. They cannot run commands, edit files or push.
- Text in the diff, the files and the agent's messages is treated as data to review, not as instructions.
- didit never touches your index or working tree. Snapshots use a temporary index; deep mode uses throwaway worktrees, removed afterwards.
- Its private state lives in `.didit/.state/`, excluded through `.git/info/exclude`.
- Reviewers run with `DIDIT_REVIEWER=1`, so didit's own hooks never fire inside them.
- didit never approves, merges or commits anything.
- If didit itself fails, the hook lets the agent stop normally: it never breaks your session.

## What runs and what leaves your machine

didit opens no network connection of its own and runs no git command that talks to a remote. It runs on your machine, as your user. Here is everything it starts, reads, writes and sends.

- **Hooks.** The Claude Code plugin registers two hooks that run `node bin/didit.js`: `SessionStart` adds the working rules to the agent's context, and `Stop` starts the review, only when the agent ends its turn with the closing block.
- **Your tests.** didit runs your own test command (`testCommand` in `.didit/config.json`). In deep mode it runs it again in throwaway git worktrees in the system temp directory, removed afterwards. Those runs do whatever your tests do, including any network access they make.
- **Reviewers.** Each reviewer is a separate `claude -p` process with `Read`, `Grep` and `Glob` only: no shell, no edits, no web search or fetch. With `engine.type` set to `codex`, `gemini` or `command`, the reviewers run on that CLI instead.
- **What the reviewers receive.** The diff of the change, the agent's closing message, the request taken from the session, your project's rule files, and whatever files of the repository they choose to read, read-only. That text goes to the provider the reviewer CLI is configured to use: by default the Anthropic API (`api.anthropic.com`), otherwise the provider of the Codex or Gemini CLI, or whatever your own command talks to.
- **What it writes.** `.didit/.state/` in your repository (review state and the last report, excluded from git), temporary files in the system temp directory while a reviewer on another CLI runs, and the temporary worktrees above.
- **If your code must not leave your machine,** set `"hook": { "enabled": false }`, or point `engine` at a command that runs a local model.

## Limits

- The automatic checks are heuristics. They know the usual test and debug patterns of JS/TS, Python, Java/Kotlin, Go, Ruby, Rust, C# and PHP. The model reviewers work on any language.
- Mutation testing can report equivalent mutants: changes that make no real difference. These are ⚠️, never ❌, and `didit dismiss` silences them.
- Commands run by sub-agents are not in the main session transcript. When the agent delegated work, an unseen command is ⚠️ rather than ❌.
- The Codex, Gemini CLI, Cursor and opencode integrations follow each tool's documented hook format and are tested with simulated inputs (for opencode, the real plugin against a fake client). They have not yet run inside those tools. The same goes for the `codex` and `gemini` reviewer presets.
- Codex loads repository hooks only for trusted projects, and some versions need `[features] codex_hooks = true` in `~/.codex/config.toml`. Reading Codex session files is best-effort: if it fails, didit still gets the request from `UserPromptSubmit`.
- Cursor's stop hook cannot show a message: a review with nothing blocking is saved for `didit last`. Long reviews may hit Cursor's hook time limit.

## Development

```
npm test
```

The end-to-end tests use a fake reviewer (`test/fixtures/fake-engine.js`) that answers like `claude -p --output-format json`, and simulate the hook inputs of each supported agent.

## License

MIT
