---
name: tests
title: would the tests catch a real bug
when: always
---
Judge the tests by one standard: **if someone broke the new code, would the suite notice?** Imagine deleting one of the new lines, inverting one of the new conditions, or passing a different value to a call the change added. At least one test should go red for each.

Look for:

- **Untested behaviour.** New branches, error handling and new connections between parts of the system (a handler calling a service, a service writing to storage, a UI piece calling an API) with no test that checks the outcome someone actually sees. `evaluate`, or `blocker` when it is the heart of the request.
- **Tests that cannot fail.** The expected value is produced by the code under test, a value is compared with itself, or a snapshot simply records whatever the code returns today.
- **Mocks that prove nothing.** A test that only checks a mock was called, never with which arguments, when the arguments are the point.
- **Testing the wrong thing.** Reading the source file as text, or poking at private internals, instead of checking behaviour from the outside.
- **Bugfix without a reproduction.** For a fix, a test that would have failed before the fix.
- **A weaker suite.** Tests deleted, skipped, loosened, or rewritten to match the new output just to get green.

Be concrete: name the line that no test protects ("remove the check at line 42 and every test still passes").

For each item of the agent under "tested" that describes a test (not a command), return a verdict in `claims` (kind `tested`, with its index): `verified` if that test exists in the change and really checks what the item says; `not_done` if it does not exist or checks something else (say what in `note`; didit turns it into a finding, so do not report it twice); `partial` or `unclear` otherwise. Leave out items that are only a command: didit checks those itself.
