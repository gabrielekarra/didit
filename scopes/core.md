---
name: core
title: bugs in the changed code
when: always
---
Find real defects that this change introduces or exposes:

- logic errors: wrong or inverted conditions, off-by-one, wrong variable, missing case in a switch or branch
- error paths the change creates and does not handle: a call that can fail, a promise not awaited, a value that can be null or empty where it is used
- broken callers: code elsewhere that relies on something this change modified (signature, return value, side effect, behaviour). Use Grep to find the callers.
- ordering and concurrency problems, leaks (listeners, timers, connections, files), data written twice or not at all
- security problems in the changed lines: injection, missing authorization check, secrets in code, unsafe deserialization

For every finding, describe the concrete scenario in `detail`: which input or state leads to which wrong result. If you cannot describe the scenario, do not report it.
