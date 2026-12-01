import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkClaims } from '../src/checks/claims.js';
import { riskAreas } from '../src/checks/risk.js';
import { checkSimplicity } from '../src/checks/simplicity.js';
import { checkTests } from '../src/checks/tests.js';
import { isTestFile, parseDiff } from '../src/diff.js';
import { makeT } from '../src/i18n.js';

const t = makeT('en');

function fileDiff(path, removed, added, status = 'modified') {
  const header =
    status === 'added'
      ? `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n`
      : status === 'deleted'
        ? `diff --git a/${path} b/${path}\ndeleted file mode 100644\n--- a/${path}\n+++ /dev/null\n`
        : `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n`;
  const body = [...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join('\n');
  return `${header}@@ -1,${removed.length} +1,${added.length} @@\n${body}\n`;
}

test('parseDiff tracks status, paths and line numbers', () => {
  const files = parseDiff(
    fileDiff('src/a.js', ['old'], ['new1', 'new2']) +
      fileDiff('src/b.js', [], ['x'], 'added') +
      fileDiff('src/c.js', ['y'], [], 'deleted') +
      'diff --git a/old.js b/new.js\nsimilarity index 100%\nrename from old.js\nrename to new.js\n',
  );
  assert.equal(files.length, 4);
  assert.deepEqual(files.map((f) => f.status), ['modified', 'added', 'deleted', 'renamed']);
  assert.equal(files[0].hunks[0].lines.find((l) => l.text === 'new2').newLine, 2);
  assert.equal(files[2].path, 'src/c.js');
  assert.equal(files[3].oldPath, 'old.js');
  assert.equal(files[3].path, 'new.js');
});

test('isTestFile knows the usual layouts', () => {
  for (const p of ['src/a.test.ts', 'tests/test_api.py', 'pkg/x_test.go', 'src/test/java/FooTest.java', '__tests__/b.js', 'spec/models/user_spec.rb']) {
    assert.ok(isTestFile(p), p);
  }
  for (const p of ['src/attest.js', 'src/contest/x.js', 'src/testing-utils.ts']) assert.ok(!isTestFile(p), p);
});

test('.only blocks, skip is flagged, tautologies block', () => {
  const files = parseDiff(
    fileDiff('test/a.test.js', [], [
      "test.only('x', () => {});",
      "it.skip('y', () => {});",
      'expect(true).toBe(true);',
      'expect(result).toBe(result);',
      'assert.ok(true);',
      'expect(sum(1, 2)).toBe(3);',
    ], 'added'),
  );
  const f = checkTests(files, t);
  const sev = (needle) => f.filter((x) => x.title.includes(needle)).map((x) => x.severity);
  assert.deepEqual(sev('runs only this test'), ['blocker']);
  assert.deepEqual(sev('switched off'), ['evaluate']);
  assert.equal(f.filter((x) => x.title.startsWith('Assertion that always passes')).length, 3);
  assert.ok(!f.some((x) => x.title.includes('sum(1, 2)')), 'a real assertion is not a tautology');
});

test('removed tests and assertions, and expectations bent to the code', () => {
  const files = parseDiff(
    fileDiff('test/a.test.js', ["it('one', () => {", '  expect(f(1)).toBe(2);', "it('two', () => {", '  expect(f(2)).toBe(4);'], ["it('one', () => {", '  expect(f(1)).toBe(3);']) +
      fileDiff('src/f.js', ['return x * 2;'], ['return x * 3;']),
  );
  const titles = checkTests(files, t).map((x) => x.title);
  assert.ok(titles.some((x) => x.startsWith('1 test(s) removed')));
  assert.ok(titles.some((x) => x.startsWith('1 assertion(s) removed')));
  assert.ok(titles.some((x) => x.startsWith('Expected value changed')));
});

test('leftovers are found, JS private fields are not commented code', () => {
  const files = parseDiff(
    fileDiff('src/a.js', [], ['console.log(x);', 'debugger;', '// TODO: later', '// doThing(a, b);', '  #count = 0;']) +
      fileDiff('src/b.py', [], ['breakpoint()', '# result = compute(x)', '# This explains the code']),
  );
  const f = checkSimplicity('/nonexistent', files, 'HEAD', 'HEAD', t);
  const titles = f.map((x) => `${x.severity}:${x.title}`);
  assert.ok(titles.includes('minor:Debug leftover: `console.log(x);`'));
  assert.ok(titles.includes('evaluate:Debug leftover: `debugger;`'));
  assert.ok(titles.includes('evaluate:Debug leftover: `breakpoint()`'));
  assert.ok(titles.some((x) => x.includes('TODO left')));
  assert.ok(titles.some((x) => x.includes('`// doThing(a, b);`')));
  assert.ok(titles.some((x) => x.includes('`# result = compute(x)`')));
  assert.ok(!titles.some((x) => x.includes('#count')));
  assert.ok(!titles.some((x) => x.includes('This explains')));
});

test('risk areas', () => {
  const files = parseDiff(
    fileDiff('db/migrations/001_add.sql', [], ['ALTER TABLE x;'], 'added') +
      fileDiff('api/openapi.yaml', ['a'], ['b']) +
      fileDiff('src/auth/session.js', ['a'], ['b']) +
      fileDiff('src/old.js', ['a'], [], 'deleted') +
      fileDiff('src/ui/button.js', ['a'], ['b']),
  );
  const kinds = riskAreas(files).map((a) => a.kind);
  assert.deepEqual(kinds.sort(), ['contract', 'deletion', 'migration', 'sensitive']);
  assert.deepEqual(riskAreas(parseDiff(fileDiff('src/ui/button.js', ['a'], ['b']))), []);
});

test('claims: missing files and commands that were not run, failed or ran too early', () => {
  const files = parseDiff(fileDiff('src/limit.js', ['a'], ['b']));
  const receipt = {
    done: ['Added the limit (src/limit.js)', 'Showed the message (LoginForm.vue)'],
    tested: ['`npm test` → passed', '`npm run lint` → ok', '`npm run e2e` → ok', '`npm run build` → ok'],
    untested: [],
    next: [],
  };
  const timeline = [
    { index: 0, kind: 'bash', command: 'npm run build', ok: true },
    { index: 1, kind: 'edit', file: 'src/limit.js' },
    { index: 2, kind: 'bash', command: 'npm test', ok: false },
    { index: 3, kind: 'bash', command: 'cd /repo && npm run lint', ok: true },
  ];
  const { findings, verified } = checkClaims(receipt, timeline, files, t);
  const by = (s) => findings.filter((f) => f.title.startsWith(s)).map((f) => f.severity);
  assert.deepEqual(by('Says it changed LoginForm.vue'), ['evaluate']);
  assert.deepEqual(by('Says it ran `npm test`, but the last run failed'), ['blocker']);
  assert.deepEqual(by('Says it ran `npm run e2e`, but it was not run'), ['blocker']);
  assert.deepEqual(by('Says it ran `npm run build`, but the last run was before'), ['evaluate']);
  assert.equal(verified.length, 1);
  assert.match(verified[0].text, /npm run lint/);
});
