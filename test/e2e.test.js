import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'didit.js');
const FAKE = path.join(ROOT, 'test', 'fixtures', 'fake-engine.js');

function sh(cwd, cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', ...opts, env: { ...process.env, DIDIT_REVIEWER: '', ...(opts.env || {}) } });
  if (r.error) throw r.error;
  return r;
}

function write(dir, rel, content) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), content);
}

/** A small repo: main has a working function and test; the branch adds a feature the way an agent might. */
function makeRepo(config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'didit-e2e-'));
  sh(dir, 'git', ['init', '-q', '-b', 'main']);
  sh(dir, 'git', ['config', 'user.email', 't@t']);
  sh(dir, 'git', ['config', 'user.name', 't']);
  write(dir, 'package.json', JSON.stringify({ name: 'x', type: 'module', scripts: { test: 'node --test' } }));
  write(dir, 'src/limit.js', 'export function allowed(n) {\n  return n < 5;\n}\n');
  write(dir, 'test/limit.test.js', "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { allowed } from '../src/limit.js';\ntest('under', () => assert.strictEqual(allowed(1), true));\n");
  sh(dir, 'git', ['add', '-A']);
  sh(dir, 'git', ['commit', '-qm', 'base']);
  sh(dir, 'git', ['checkout', '-qb', 'feature']);
  write(dir, '.didit/config.json', JSON.stringify({ testCommand: 'node --test', engine: { type: 'command', command: ['node', FAKE] }, ...config }));
  return dir;
}

function transcript(dir, lastText, extra = []) {
  const file = path.join(dir, '..', `${path.basename(dir)}.jsonl`);
  const lines = [
    { type: 'user', message: { content: 'Aggiungi un limite di 5 tentativi e mostra il messaggio nel form' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'e', name: 'Edit', input: { file_path: `${dir}/src/limit.js` } }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'node --test' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b', content: 'ok' }] } },
    ...extra,
    { type: 'assistant', message: { content: [{ type: 'text', text: lastText }] } },
  ];
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return file;
}

const BLOCK = '✅ Ho fatto:\n- Aggiunto il limite (src/limit.js)\n- Mostrato il messaggio nel form (LoginForm.vue)\n🧪 Ho testato:\n- `node --test` → passati\n➡️ Prossimo passo:\n- Prova a mano';

function stop(dir, tr, env = {}) {
  const input = JSON.stringify({ session_id: 's1', transcript_path: tr, cwd: dir, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: BLOCK });
  const r = sh(dir, 'node', [BIN, 'hook', 'stop'], { input, env });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

test('Stop hook: blocks with the plain report, then skips the same state', () => {
  const dir = makeRepo();
  write(dir, 'src/limit.js', 'export function allowed(n, max = 5) {\n  console.log(n);\n  return n < max;\n}\n');
  const tr = transcript(dir, BLOCK);
  const log = path.join(dir, '..', `${path.basename(dir)}.log`);
  const out = stop(dir, tr, { FAKE_ENGINE_LOG: log });
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /^\[didit\]/);
  assert.match(out.reason, /Ho controllato: richiesta, bug, test, semplicità, controlli automatici/);
  assert.match(out.reason, /✅ Aggiunto il limite \(src\/limit\.js\)/);
  assert.match(out.reason, /❌ "Mostrato il messaggio nel form \(LoginForm\.vue\)": the form is not changed/);
  assert.match(out.reason, /✅ `node --test` eseguito dopo l'ultima modifica/);
  assert.match(out.reason, /🔹 Avanzo di debug: `console\.log\(n\);`/);
  assert.match(out.reason, /⚠️ The extra check is never reached/);
  assert.doesNotMatch(out.reason, /Speculative remark/, 'the verify pass drops what it disproves');
  assert.doesNotMatch(out.reason, /Dice di aver modificato LoginForm/, 'no duplicate of the reviewer verdict');
  assert.match(out.reason, /Prossimo passo:\n- Correggi i punti ❌/);
  // Every reviewer ran as a separate process flagged as a reviewer.
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.ok(calls.every((c) => c.endsWith('|1')));
  assert.ok(calls.some((c) => c.startsWith('verify')));
  // The same state is not reviewed twice.
  assert.equal(stop(dir, tr), null);
  // didit never touches the user's index.
  assert.equal(sh(dir, 'git', ['diff', '--cached', '--name-only']).stdout.trim(), '');
  assert.ok(fs.existsSync(path.join(dir, '.didit/.state/last-review.md')));
  assert.match(sh(dir, 'git', ['status', '--porcelain', '-uall']).stdout, /\?\? \.didit\/config\.json/);
  assert.doesNotMatch(sh(dir, 'git', ['status', '--porcelain', '-uall']).stdout, /\.state/);
});

test('Stop hook: silent without the closing block, inside a reviewer, and with no changes', () => {
  const dir = makeRepo();
  write(dir, 'src/limit.js', 'export function allowed(n) {\n  return n <= 5;\n}\n');
  const tr = transcript(dir, 'Just answering a question.');
  const input = JSON.stringify({ session_id: 's', transcript_path: tr, cwd: dir });
  assert.equal(sh(dir, 'node', [BIN, 'hook', 'stop'], { input }).stdout, '');
  assert.equal(stop(dir, transcript(dir, BLOCK), { DIDIT_REVIEWER: '1' }), null);
  sh(dir, 'git', ['checkout', '-q', '--', 'src/limit.js']);
  fs.rmSync(path.join(dir, '.didit'), { recursive: true });
  assert.equal(stop(dir, transcript(dir, BLOCK)), null);
});

test('Stop hook: previous findings get resolved, and the loop stops at maxRounds', () => {
  const dir = makeRepo({ maxRounds: 2 });
  write(dir, 'test/limit.test.js', "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { allowed } from '../src/limit.js';\ntest.only('under', () => assert.strictEqual(allowed(1), true));\n");
  write(dir, 'src/limit.js', 'export function allowed(n) {\n  return n <= 5;\n}\n');
  const tr = transcript(dir, BLOCK);
  const first = stop(dir, tr);
  assert.equal(first.decision, 'block');
  assert.match(first.reason, /❌ `test\.only/);
  // The agent removes .only: the next round reports it fixed, but the request finding is still open.
  write(dir, 'test/limit.test.js', "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { allowed } from '../src/limit.js';\ntest('under', () => assert.strictEqual(allowed(1), true));\n");
  const second = stop(dir, tr);
  assert.equal(second.decision, undefined, 'round 2 of 2 does not block any more');
  assert.match(second.systemMessage, /Risolto dal giro precedente: `test\.only/);
  assert.match(second.systemMessage, /Raggiunto il limite di 2 giri/);
  write(dir, 'src/limit.js', 'export function allowed(n) {\n  return n <= 6;\n}\n');
  assert.match(stop(dir, tr).systemMessage, /Raggiunto il limite di 2 giri/);
  // A new message from the user starts a new task: rounds start again.
  const tr2 = transcript(dir, BLOCK, [{ type: 'user', message: { content: 'Ora cambia il limite a 6 e aggiorna il messaggio' } }]);
  assert.equal(stop(dir, tr2).decision, 'block');
});

test('SessionStart hook gives the agent its rules', () => {
  const dir = makeRepo();
  const r = sh(dir, 'node', [BIN, 'hook', 'session-start'], { input: JSON.stringify({ cwd: dir, source: 'startup' }) });
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(out.hookSpecificOutput.additionalContext, /✅ I did:/);
  assert.match(out.hookSpecificOutput.additionalContext, /Ho fatto \/ Ho testato \/ Non testato \/ Prossimo passo/);
  write(dir, '.didit/config.json', JSON.stringify({ hook: { enabled: false } }));
  assert.equal(sh(dir, 'node', [BIN, 'hook', 'session-start'], { input: JSON.stringify({ cwd: dir }) }).stdout, '');
});

test('didit check: exit code, JSON output, dismiss', () => {
  const dir = makeRepo();
  write(dir, 'test/limit.test.js', "import { test } from 'node:test';\ntest.only('x', () => {});\n");
  const r = sh(dir, 'node', [BIN, 'check', '--transcript', 'none', '--json']);
  assert.equal(r.status, 1);
  const json = JSON.parse(r.stdout);
  assert.equal(json.blocking, true);
  const only = json.findings.find((f) => f.title.includes('.only'));
  assert.ok(only);
  const d = sh(dir, 'node', [BIN, 'dismiss', only.id, 'intended']);
  assert.equal(d.status, 0, d.stderr);
  assert.match(fs.readFileSync(path.join(dir, '.didit/rules.md'), 'utf8'), new RegExp(`\\[dismissed:${only.id}\\].*Reason: intended`));
  const again = sh(dir, 'node', [BIN, 'check', '--transcript', 'none', '--json']);
  assert.ok(!JSON.parse(again.stdout).findings.some((f) => f.id === only.id));
});

test('deep mode: the regression check and mutation testing run in throwaway worktrees', () => {
  const dir = makeRepo({ deep: { regressionCommand: 'node --test {files}', maxMutants: 10 } });
  write(dir, 'src/limit.js', 'export function allowed(n, max = 5) {\n  if (n < 0) {\n    return false;\n  }\n  return n < max;\n}\n');
  write(dir, 'test/limit.test.js', "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { allowed } from '../src/limit.js';\ntest('under', () => assert.strictEqual(allowed(1), true));\ntest('negative', () => assert.strictEqual(allowed(-1), false));\n");
  const before = sh(dir, 'git', ['status', '--porcelain']).stdout;
  const r = sh(dir, 'node', [BIN, 'review', '--deep', '--no-llm', '--transcript', 'none', 'fix: i tentativi negativi non devono passare']);
  assert.match(r.stdout, /✅ Il nuovo test fallisce senza la modifica e passa con la modifica/);
  assert.match(r.stdout, /Ho rotto il codice nuovo \d+ volte/);
  assert.match(r.stdout, /Se cambio `<` in `<=`, nessun test diventa rosso — src\/limit\.js:5/);
  assert.equal(sh(dir, 'git', ['status', '--porcelain']).stdout, before, 'working tree untouched');
  assert.equal(sh(dir, 'git', ['worktree', 'list']).stdout.trim().split('\n').length, 1, 'worktrees removed');
  assert.equal(fs.readFileSync(path.join(dir, 'src/limit.js'), 'utf8').includes('n < max'), true);
});

test('deep mode: a test that also passes without the fix is reported', () => {
  const dir = makeRepo({ deep: { regressionCommand: 'node --test {files}', maxMutants: 0 } });
  write(dir, 'src/limit.js', 'export function allowed(n) {\n  if (n < 0) return false;\n  return n < 5;\n}\n');
  write(dir, 'test/limit.test.js', "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { allowed } from '../src/limit.js';\ntest('under', () => assert.strictEqual(allowed(1), true));\ntest('also under', () => assert.strictEqual(allowed(2), true));\n");
  const r = sh(dir, 'node', [BIN, 'review', '--deep', '--bugfix', '--no-llm', '--transcript', 'none']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /❌ The new test also passes without the change: it does not catch the bug/);
});
