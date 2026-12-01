---
name: previous
title: findings from the previous round
when: previous
---
The previous review round reported the findings listed under "Previous findings". For each one, look at the current code and return a verdict in `previous` with its id:

- `resolved`: the problem is gone and was fixed properly. Hiding it does not count: a deleted or skipped test, a swallowed error or a removed check is not a fix.
- `open`: the problem is still there.

Do not report new findings, unless a fix introduced a new problem.
