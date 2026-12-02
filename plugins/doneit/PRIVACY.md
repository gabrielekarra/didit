# doneit privacy policy

Last updated: 2 December 2026.

doneit is a set of text instructions for Claude: two skills and one agent. It has no code of its own, no hooks, no servers, no accounts and no analytics.

## What data doneit handles

The author of doneit (gabrielekarra) does not collect, receive, store or share any data from people who use it. There is no service behind the plugin to send data to.

When you run a review, Claude reads your change (the git diff and the files around it) and your test output, and the reviewer agents read files in your repository. This happens inside your own Claude session. That content is processed by Claude as part of your conversation, under your agreement with Anthropic and Anthropic's privacy policy, exactly like anything else you ask Claude to look at. doneit does not send it anywhere else.

## What doneit writes

A normal review does not change your files. Deep mode, which you confirm before it starts, creates a temporary git worktree outside your repository, runs your tests there with small changes, and removes the worktree when it finishes. Nothing is kept.

## Personal data and children

doneit does not look for personal data and does not keep any. It is a tool for developers and is not intended for users under 18.

## Changes and questions

If this policy changes, the new version will be published in this file, in the repository at https://github.com/gabrielekarra/didit. For questions, open an issue in that repository.
