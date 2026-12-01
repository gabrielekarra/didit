---
name: simplicity
title: the smallest change that fits this codebase
when: always
---
Judge whether this is the smallest, simplest change that solves the request, written the way this codebase already does things.

- **Minimal diff.** Every changed hunk must trace back to the request. Report unrelated refactors, renames, reformatting and extra features (`evaluate`).
- **Simplest version.** Report abstractions with a single use (a new helper, class, factory, hook, composable or option with one caller), generic machinery for one case, configuration nobody asked for. Report it only if you can write the shorter alternative in `fix`. No alternative, no finding.
- **Existing patterns.** Report when the change does something the codebase already does in another way: a second helper next to an existing one, a different error-handling style, a different way to call the API, manage state or read config. You must cite the existing example as `path:line` in `evidence` (use Grep to find it). No reference, no finding. Duplicating something that already exists is `evaluate`; other pattern differences are `minor`.
- **Readability.** Unclear names, deep nesting, functions much longer than the rest of the file. Always `minor`.

Never use `blocker` in this scope.
