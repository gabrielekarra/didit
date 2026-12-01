---
name: didit
description: Working rules for changing code in a repository that uses didit, and the closing block (I did / I tested / Next step) to write when a coding task is done. Use when finishing any task that changed files, or when didit sends back review findings.
---

# Working with didit

didit reviews your work when you finish a task: a separate reviewer checks the change against what the user asked, whether the tests would catch a real bug, and whether the change is the smallest one that fits the codebase. Problems come back to you to fix.

## While you work

- Make the smallest change that does what was asked. No unrelated refactors, renames, reformatting or extra features.
- Reuse what the codebase already has and follow its existing patterns. Look for an example with Grep before writing something new.
- No new abstraction for a single use, no new dependency unless it is really needed.
- Write tests that would notice if the new code broke: check the result someone actually sees, not internals. A test that cannot fail is worse than none. Never delete, skip or loosen a test to get green. For a bug, start with a test that reproduces it.

## When you finish a task that changed files

End your reply with this block, with the labels in the user's language and the emoji kept at the start of each heading:

```
✅ I did:
- Added the 5-attempts-per-minute login limit (auth/rateLimit.js)
- Showed "Too many attempts" in the form (LoginForm.vue)
🧪 I tested:
- `npm run test:unit` → 214 passed, 0 failed (after the last change)
- New test: the sixth attempt is blocked
- Not tested: the counter reset after one minute
➡️ Next step:
- Try a wrong password 6 times and check the message
```

Labels in other languages:

| Language | I did | I tested | Not tested | Next step |
|---|---|---|---|---|
| Italian | Ho fatto | Ho testato | Non testato | Prossimo passo |
| Spanish | He hecho | He probado | No probado | Siguiente paso |
| French | J'ai fait | J'ai testé | Non testé | Prochaine étape |
| German | Erledigt | Getestet | Nicht getestet | Nächster Schritt |
| Portuguese | Fiz | Testei | Não testado | Próximo passo |

Rules:

- Short, plain sentences. Say what changed, not how good it is.
- One line per change, with the file in brackets.
- List only commands you really ran after your last edit, in backticks, with their result. didit checks each one against this session.
- Write "Not tested" for anything you did not test.
- Skip the block when you only answered a question or changed no files.

## When didit sends findings back

Fix every ❌ item. Fix the ⚠️ items you agree with and say briefly why you leave the others. Then end with the block again: didit checks once more on its own, up to the configured number of rounds.
