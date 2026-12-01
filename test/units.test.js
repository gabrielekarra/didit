import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { maskCode, mutantsForLine } from '../src/deep/mutation.js';
import { extractJson, parseEngineOutput } from '../src/engine.js';
import { detectLanguage, makeT, resolveLanguage } from '../src/i18n.js';
import { failureExcerpt } from '../src/review.js';
import { checkCommandClaim, parseTranscript } from '../src/transcript.js';
import { parseFrontmatter } from '../src/util.js';

test('detectLanguage', () => {
  assert.equal(detectLanguage('Aggiungi un limite di tentativi e mostra il messaggio che non deve sparire'), 'it');
  assert.equal(detectLanguage('Add a login limit and show the message when it is reached'), 'en');
  assert.equal(detectLanguage('Añade un límite para que el usuario no pueda entrar con la contraseña'), 'es');
  assert.equal(detectLanguage('Ajoute une limite pour les tentatives de connexion dans le formulaire'), 'fr');
  assert.equal(detectLanguage('Füge eine Grenze für die Anmeldung hinzu und zeige die Meldung nicht'), 'de');
  assert.equal(detectLanguage('Adicione um limite para que o usuário não possa entrar com isso'), 'pt');
  assert.equal(detectLanguage('ok'), null);
  assert.equal(resolveLanguage('de', 'anything'), 'de');
  assert.equal(resolveLanguage('auto', 'ok'), null);
});

test('makeT falls back to English and fills variables', () => {
  const t = makeT('xx');
  assert.equal(t('testsFail', { cmd: 'npm test', code: 1 }), '`npm test` run by didit: fails (exit 1)');
  assert.equal(makeT('it')('done'), 'Ho fatto');
  assert.equal(makeT('it', { done: 'Fatto' })('done'), 'Fatto');
});

test('extractJson and parseEngineOutput', () => {
  assert.deepEqual(extractJson('blah ```json\n{"a":1}\n``` more'), { a: 1 });
  assert.deepEqual(extractJson('Here: {"findings": []} done'), { findings: [] });
  assert.equal(extractJson('no json'), null);
  const ok = parseEngineOutput(JSON.stringify({ type: 'result', is_error: false, result: '', structured_output: { findings: [] }, total_cost_usd: 0.2 }));
  assert.deepEqual(ok, { ok: true, data: { findings: [] }, cost: 0.2 });
  const fromText = parseEngineOutput(JSON.stringify({ type: 'result', is_error: false, result: 'x ```json\n{"findings":[{"severity":"minor","title":"t"}]}\n```' }));
  assert.equal(fromText.data.findings[0].title, 't');
  const err = parseEngineOutput(JSON.stringify({ type: 'result', is_error: true, result: 'Authentication error' }));
  assert.equal(err.ok, false);
  assert.match(err.error, /Authentication/);
  assert.equal(parseEngineOutput('').ok, false);
});

test('transcript: requests, timeline and command claims', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'didit-tr-'));
  const file = path.join(dir, 't.jsonl');
  const lines = [
    { type: 'user', message: { content: 'Fix the login bug' } },
    { type: 'user', isMeta: true, message: { content: 'meta stuff' } },
    { type: 'user', message: { content: '<command-name>/didit:review</command-name><command-args>check the form</command-args>' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'npm test' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b', name: 'Edit', input: { file_path: '/r/a.js' } }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'c', name: 'Bash', input: { command: 'npm run lint' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c', content: 'Exit code 2\nerrors', is_error: true }] } },
    { type: 'user', message: { content: '[didit] Review of your change: ...' } },
    { type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'sub-agent text' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: '✅ I did:\n- x' }] } },
  ];
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\nnot json\n');
  const tr = parseTranscript(file);
  assert.deepEqual(tr.requests, ['Fix the login bug', 'check the form']);
  assert.equal(tr.lastAssistantText, '✅ I did:\n- x');
  assert.deepEqual(tr.timeline.map((s) => s.kind), ['bash', 'edit', 'bash']);
  assert.equal(checkCommandClaim(tr.timeline, 'npm test'), 'before_edit');
  assert.equal(checkCommandClaim(tr.timeline, 'npm run lint'), 'failed');
  assert.equal(checkCommandClaim(tr.timeline, 'npm run e2e'), 'not_run');
  assert.deepEqual(parseTranscript(path.join(dir, 'missing.jsonl')).requests, []);
});

test('mutation: operators only in code, not in strings, arrows or generics', () => {
  assert.equal(maskCode('if (a > b) log("x > y") // c > d', 'js'), 'if (a > b) log("     ")         ');
  assert.equal(maskCode("x = 'a#b'  # note", 'py'), "x = '   '        ");
  const ms = mutantsForLine('  if (a > b && ok) {', 'js').map((m) => m.text.trim());
  assert.ok(ms.includes('if (a >= b && ok) {'));
  assert.ok(ms.includes('if (a > b || ok) {'));
  assert.deepEqual(mutantsForLine('  const f = (x) => x;', 'js'), []);
  assert.deepEqual(mutantsForLine('  log("a > b");', 'js').filter((m) => m.to !== '(removed)'), []);
  assert.ok(!mutantsForLine('  const m: Map<string, number> = new Map();', 'js').some((m) => m.from === '>' || m.from === '<'));
  assert.deepEqual(mutantsForLine('  saveUser(user);', 'js').map((m) => m.to), ['(removed)']);
  assert.deepEqual(mutantsForLine('    save_user(user)', 'py').map((m) => m.text), ['    pass']);
  assert.deepEqual(mutantsForLine("import { x } from './y.js';", 'js'), []);
});

test('failureExcerpt keeps the lines that say what failed', () => {
  const out = 'TAP version 13\n# Subtest: a\nok 1 - a\nnot ok 2 - b\n  error: expected 3 received 2\n# fail 1\n# pass 1\n';
  assert.equal(failureExcerpt(out), 'not ok 2 - b\n  error: expected 3 received 2');
});

test('parseFrontmatter', () => {
  const { data, body } = parseFrontmatter('---\nname: i18n\nenabled: false\ntags: [a, b]\n---\nBody');
  assert.deepEqual(data, { name: 'i18n', enabled: false, tags: ['a', 'b'] });
  assert.equal(body, 'Body');
});
