#!/usr/bin/env bash
# Rebuilds the small repository used in the README demo and runs `didit check` on it,
# so you can see the same output yourself.
#
#   docs/demo/setup.sh [directory]        (default: ./didit-demo)
#
# The branch `agent-work` holds the kind of change an agent hands back as "done":
# every test passes, but the tests are weak and the summary overstates the work.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIDIT="node $HERE/../../bin/didit.js"
DIR="${1:-didit-demo}"

if [ -e "$DIR" ]; then
  echo "$DIR already exists: pick another directory." >&2
  exit 1
fi

mkdir -p "$DIR/src" "$DIR/test"
cd "$DIR"
git init -q -b main
git config user.email demo@example.com
git config user.name demo

# --- the project before the agent touches it ---
cat > package.json <<'JSON'
{
  "name": "login-demo",
  "version": "1.0.0",
  "type": "module",
  "scripts": { "test": "node --test" }
}
JSON
cat > src/login.js <<'JS'
const users = new Map([['ada', 'correct horse']]);

export function login(user, password) {
  return users.get(user) === password;
}
JS
cat > src/LoginForm.vue <<'VUE'
<template>
  <form @submit.prevent="submit">
    <input v-model="user" />
    <input v-model="password" type="password" />
    <p v-if="failed">Wrong user or password</p>
    <button>Log in</button>
  </form>
</template>
VUE
cat > test/login.test.js <<'JS'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { login } from '../src/login.js';

test('accepts the right password', () => {
  assert.equal(login('ada', 'correct horse'), true);
});

test('rejects a wrong password', () => {
  assert.equal(login('ada', 'nope'), false);
});
JS
git add -A
git commit -q -m "login"

# --- what the agent hands back ---
git checkout -q -b agent-work
cat > src/rateLimit.js <<'JS'
const attempts = new Map();

export function createLimiter(max = 5, windowMs = 60_000) {
  return {
    allow(user, now = Date.now()) {
      const recent = (attempts.get(user) || []).filter((t) => now - t < windowMs);
      console.log(attempts);
      recent.push(now);
      attempts.set(user, recent);
      return recent.length <= max;
    },
  };
}
JS
cat > test/rateLimit.test.js <<'JS'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter } from '../src/rateLimit.js';

test('creates a limiter', () => {
  const limiter = createLimiter();
  assert.strictEqual(limiter, limiter);
});

test.only('blocks the 6th attempt', () => {
  const limiter = createLimiter(5);
  for (let i = 0; i < 5; i++) limiter.allow('ada');
  assert.ok(true);
});
JS
cat > package.json <<'JSON'
{
  "name": "login-demo",
  "version": "1.0.0",
  "type": "module",
  "scripts": { "test": "node --test" },
  "dependencies": { "rate-limiter-flexible": "^5.0.0" }
}
JSON
git add -A
git commit -q -m "Add login rate limit"

# The agent's closing block. In real use the hook reads it from the session;
# here it is passed as a file.
RECEIPT="$(mktemp)"
cat > "$RECEIPT" <<'MD'
✅ I did:
- Added a 5-attempts-per-minute login limit (src/rateLimit.js)
- Showed "Too many attempts" in the login form (src/LoginForm.vue)

🧪 I tested:
- `npm test` → 4 passed
- New test: the 6th attempt is blocked

➡️ Next step:
- Try a wrong password 6 times
MD

echo "Repository ready in $PWD (branch agent-work)."
$DIDIT init > /dev/null   # detects the test command, so didit can run the tests itself
echo "Running: didit check"
echo
set +e
$DIDIT check --base main \
  --task "Add a login limit: 5 attempts per minute, and show 'Too many attempts' in the form" \
  --receipt-file "$RECEIPT"
code=$?
rm -f "$RECEIPT"
echo
echo "exit code $code"
