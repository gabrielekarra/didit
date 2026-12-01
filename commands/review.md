---
description: Review the current change with didit (request, tests, simplicity, risk)
argument-hint: "[--deep] [what you asked, if it is not in this session]"
allowed-tools: Bash(node:*)
---
Run this command with the Bash tool, with a timeout of 600000 ms, and wait for it to finish:

```
node "${CLAUDE_PLUGIN_ROOT}/bin/didit.js" review --transcript auto $ARGUMENTS
```

Then show the user the output exactly as it was printed: do not reword, shorten or summarise it.
If it contains ❌ items, ask the user whether you should fix them. Do not start fixing on your own.
