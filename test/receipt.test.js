import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractCommand, extractFiles, parseReceipt } from '../src/receipt.js';

test('parses the Italian block with emoji headings', () => {
  const r = parseReceipt(`Fatto, ecco il riepilogo.

✅ Ho fatto:
- Aggiunto il limite di login (auth/rateLimit.js)
- Mostrato il messaggio nel form (LoginForm.vue)
🧪 Ho testato:
- \`npm run test:unit\` → 214 passati
- Non testato: il reset dopo un minuto
➡️ Prossimo passo:
- Prova 6 password sbagliate`);
  assert.deepEqual(r.done, ['Aggiunto il limite di login (auth/rateLimit.js)', 'Mostrato il messaggio nel form (LoginForm.vue)']);
  assert.deepEqual(r.tested, ['`npm run test:unit` → 214 passati']);
  assert.deepEqual(r.untested, ['il reset dopo un minuto']);
  assert.deepEqual(r.next, ['Prova 6 password sbagliate']);
});

test('parses bold English labels without emoji, and a German block', () => {
  const en = parseReceipt('**I did:**\n- Fixed the bug (src/a.ts)\n\n**I tested:**\n- `pytest -q` → ok\n**Next step:**\n- merge');
  assert.deepEqual(en.done, ['Fixed the bug (src/a.ts)']);
  assert.deepEqual(en.tested, ['`pytest -q` → ok']);
  const de = parseReceipt('## Erledigt\n- Datei geändert (x.py)\n## Getestet\n- Nicht getestet: Randfälle\n## Nächster Schritt\n- prüfen');
  assert.deepEqual(de.done, ['Datei geändert (x.py)']);
  assert.deepEqual(de.untested, ['Randfälle']);
});

test('an emoji heading works in a language didit has no labels for', () => {
  const r = parseReceipt('✅ 完了:\n- ファイルを変更 (a.js)\n🧪 テスト:\n- `npm test` → OK\n➡️ 次:\n- 確認');
  assert.deepEqual(r.done, ['ファイルを変更 (a.js)']);
  assert.deepEqual(r.tested, ['`npm test` → OK']);
  assert.deepEqual(r.next, ['確認']);
});

test('hidden markers are accepted', () => {
  const r = parseReceipt('<!-- didit:done -->\n- one\n<!-- didit:tested -->\n- `go test ./...` ok');
  assert.deepEqual(r.done, ['one']);
  assert.deepEqual(r.tested, ['`go test ./...` ok']);
});

test('no block, or a block with nothing done, means no receipt', () => {
  assert.equal(parseReceipt('Here is the answer to your question.'), null);
  assert.equal(parseReceipt('✅ I did:\n\nNothing really.'), null);
  assert.equal(parseReceipt(''), null);
});

test('prose after the block ends the section', () => {
  const r = parseReceipt('✅ I did:\n- a change (a.js)\nLet me know if you need more.');
  assert.deepEqual(r.done, ['a change (a.js)']);
});

test('extractCommand finds commands, not descriptions', () => {
  assert.equal(extractCommand('`npm run test:unit` → 214 passed'), 'npm run test:unit');
  assert.equal(extractCommand('pytest -q tests/test_x.py: 3 passed'), 'pytest -q tests/test_x.py');
  assert.equal(extractCommand('./gradlew test → ok'), './gradlew test');
  assert.equal(extractCommand('New test: the sixth attempt is blocked'), null);
  assert.equal(extractCommand('`the login form` by hand'), null);
});

test('extractFiles finds the files a line names', () => {
  assert.deepEqual(extractFiles('Added the limit (auth/rateLimit.js)'), ['auth/rateLimit.js']);
  assert.deepEqual(extractFiles('Changed `LoginForm.vue` and `src/a.ts:12`').sort(), ['LoginForm.vue', 'src/a.ts']);
  assert.deepEqual(extractFiles('Bumped to 1.2.3 (see https://x.org/a.js)'), []);
  assert.deepEqual(extractFiles('Cleaned up, e.g. the helpers'), []);
});
