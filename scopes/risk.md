---
name: risk
title: risk and reversibility
when: risk
---
The change touches the risky areas listed under "Risky areas touched". Decide whether anything here is hard to undo or can break something outside this repository, and whether the evidence that it is safe is there.

- **Database migrations and data changes:** can it be rolled back (a down migration or a safe way back)? Can it lose or corrupt data? Is it safe on a large table and while the old code is still running?
- **API, schema and contract changes:** do existing clients still work? If not, are versioning and the consumers handled?
- **Config, infrastructure, CI, environment files:** what breaks if this is wrong? Is a secret or credential committed?
- **Deleted code:** is it really unused? Grep for references.
- **Security-sensitive code** (auth, tokens, permissions, payments): does the change weaken a check?
- **Documentation:** if a contract or user-visible behaviour changed, is the relevant doc updated in the same change?

If the change is easy to undo and stays inside the repository, return an empty list.
