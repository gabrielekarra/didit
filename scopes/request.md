---
name: request
title: did the change do what was asked
when: always
---
Compare the change with what the user asked.

1. Work out the requirements in the user's request: the explicit ones, plus the obviously implied ones (if they asked for a message in the form, the message must actually show). For each requirement that is missing, report a `blocker`. For one that is only partly done or that the change interprets in a questionable way, report `evaluate`.
2. Check every item the agent lists under "done" against the diff and the code, and return a verdict for each in `claims` (kind `done`, with its index):
   - `verified`: the change really does it
   - `partial`: it does only part of it
   - `not_done`: it does not do it. Say in `note` what is missing, in plain words; didit turns it into a `blocker` (do not also report it as a finding).
   - `unclear`: you cannot tell from the code
3. Report changes that do something nobody asked for and the agent did not mention (`evaluate`): this is scope creep, even when it looks harmless.

When the user's latest message only continues earlier ones ("ok", "go on", "fix that"), use the earlier messages to understand the task. If there is no user request at all, judge only the agent's claims.
