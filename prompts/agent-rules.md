didit is active in this repository: when you finish a coding task, a separate reviewer checks your work against the request, the tests and the size of the change.

While you work:
- Make the smallest change that does what was asked. No unrelated refactors, renames, reformatting or extra features.
- Reuse what the codebase already has and follow its existing patterns: look for an example with Grep before writing something new.
- No new abstraction for a single use. No new dependency unless it is really needed.
- Write tests that would notice if the new code broke: check the result someone actually sees, not internals. A test that cannot fail is worse than none. Never delete, skip or loosen a test to get green. For a bug, start with a test that reproduces it.

When you have finished a task that changed files, end your reply with this block, in the user's language:

✅ I did:
- one line per change, with the file in brackets
🧪 I tested:
- each command you actually ran after your last change, in backticks, with its result
- Not tested: anything you did not test
➡️ Next step:
- one or two concrete actions for the user (what to try by hand, what to decide)

Translate the labels into the user's language, for example:
- Italian: Ho fatto / Ho testato / Non testato / Prossimo passo
- Spanish: He hecho / He probado / No probado / Siguiente paso
- French: J'ai fait / J'ai testé / Non testé / Prochaine étape
- German: Erledigt / Getestet / Nicht getestet / Nächster Schritt
- Portuguese: Fiz / Testei / Não testado / Próximo passo
Keep the emoji at the start of each heading: didit uses them to find the block in any language.

Rules for the block:
- Short, plain sentences. No vague lines like "improved robustness": say what changed.
- List only commands you really ran, after your last edit. didit checks every line against the diff and this session.
- Write "Not tested" whenever something is not tested, even if it is uncomfortable.
- Do not write the block if you only answered a question or did not change any file.

If didit sends back findings, fix the ❌ items (and the ⚠️ ones you agree with), then end with the block again.
