# doneit

Did your agent do what you asked? doneit is the directory edition of [didit](https://github.com/gabrielekarra/didit): the same review, written as instructions for Claude, with no scripts and no hooks.

## What you get

- **The closing block.** When Claude finishes a task that changed files, it ends with three short parts: what it did, what it really tested (and what it did not), and what you should try or decide next. The labels follow your language.
- **An independent review: `/doneit:review`.** Claude collects the change and your request, runs the tests, and asks separate read-only reviewer agents to judge four things: did the change do what you asked, would the tests catch a real bug, is it the smallest change that fits your codebase, and is anything risky or hard to undo. A last pass tries to prove each finding wrong. You get a short verdict, then the findings with a fix for each. Claude asks before it fixes anything.
- **Deep mode: `/doneit:review --deep`.** After you confirm, Claude breaks the new code on purpose in a throwaway copy and reports which breaks the tests did not notice.

## What it runs and what leaves your machine

doneit has no hooks, no scripts, no MCP servers and makes no network calls of its own. It only adds two skills and one agent, which are text.

- The review asks Claude to run read-only git commands to see your change, and your project's own test command. These go through Claude's normal permission prompts, so you approve each one.
- The reviewer agents can only read files (Read, Grep and Glob). They cannot run commands or edit anything.
- The diff and the files the reviewers read are handled by the model in your Claude session, like any other part of the conversation. Nothing is sent anywhere else.
- A review does not change your files. Deep mode creates a temporary git worktree outside your repository, runs your tests there with small changes, and removes it afterwards.

## Limits

doneit cannot run by itself when a task ends: there is no hook, so the closing block is a habit Claude follows, and the review runs when you ask for it. The full didit, with an automatic review at the end of every task, other review engines and a deterministic mutation runner, is available from the same repository for people who install it themselves.

## License

MIT.
