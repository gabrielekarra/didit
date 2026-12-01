import { addedLines, removedLines, isTestFile, isSourceFile } from '../diff.js';

const TEST_CASE = [
  /^\s*(it|test)(\.(only|skip|todo|concurrent|failing)|\.each\s*(\([^)]*\)|`[^`]*`))*\s*\(/,
  /^\s*(fit|xit|xtest)\s*\(/,
  /^\s*(async\s+)?def\s+test_\w*/,
  /@(Test|ParameterizedTest|RepeatedTest)\b/,
  /^\s*func\s+Test\w+\s*\(/,
  /^\s*(it|specify|scenario)\s+['"]/,
  /^\s*#\[test\]/,
  /^\s*\[(Fact|Theory|Test|TestMethod)\b/,
];

const ONLY = [/\b(it|test|describe|context|suite)\.only\s*\(/, /(^|[^\w.])(fit|fdescribe)\s*\(/];

const SKIP = [
  /\b(it|test|describe|context|suite)\.(skip|todo)\s*\(/,
  /(^|[^\w.])x(it|describe|test)\s*\(/,
  /@pytest\.mark\.(skip|skipif|xfail)\b/,
  /\bpytest\.skip\s*\(/,
  /@unittest\.(skip|skipIf|skipUnless|expectedFailure)\b/,
  /@(Disabled|Ignore)\b/,
  /\bt\.Skip(Now|f)?\s*\(/,
  /#\[ignore\]/,
  /\[(Fact|Theory)\s*\(\s*Skip\s*=/,
];

const TAUTOLOGY = [
  /expect\(\s*(true|false|null|undefined|-?\d+(?:\.\d+)?)\s*\)\s*\.\s*(toBe|toEqual|toStrictEqual)\(\s*\1\s*\)/,
  /expect\(\s*(['"])([^'"]*)\1\s*\)\s*\.\s*(toBe|toEqual|toStrictEqual)\(\s*\1\2\1\s*\)/,
  /expect\(\s*([A-Za-z_$][\w.$]*)\s*\)\s*\.\s*(toBe|toEqual|toStrictEqual)\(\s*\1\s*\)/,
  /expect\(\s*true\s*\)\s*\.\s*toBeTruthy\(\s*\)/,
  /expect\(\s*false\s*\)\s*\.\s*toBeFalsy\(\s*\)/,
  /^\s*assert\s+True\s*(#.*)?$/,
  /^\s*assert\s+(\d+|True|'[^']*'|"[^"]*")\s*==\s*\1\s*$/,
  /\bassertTrue\(\s*(true|True)\s*\)/,
  /\bassertFalse\(\s*(false|False)\s*\)/,
  /\bassert(Equals|Equal|Same)\(\s*([^,()]+?)\s*,\s*\2\s*\)/,
  /\bassertThat\(\s*true\s*\)\s*\.\s*isTrue\(\s*\)/,
  /\bassert(\.ok)?\(\s*(true|1|!0)\s*\)/,
  /\bassert\.(equal|strictEqual|deepEqual|deepStrictEqual)\(\s*([^,()]+?)\s*,\s*\2\s*\)/,
];

const ASSERT = /(\bexpect\s*\(|\bassert\w*\s*[(\s]|\.should\b|\bverify\s*\(|\bassertThat\s*\(|\brequire\.\w+\(|\bt\.(Error|Fatal)f?\()/;
const MATCHER = /\.\s*(toBe|toEqual|toStrictEqual|toMatch|toContain|toHaveLength|toHaveBeenCalledWith|toMatchObject|toThrow)\s*\(|\bassert(Equals|Equal|That|ListEqual|DictEqual)\s*\(|\bassert\s+.+==/;

function short(code) {
  const s = code.trim();
  return s.length > 90 ? s.slice(0, 87) + '…' : s;
}

function count(lines, patterns) {
  return lines.filter((l) => patterns.some((re) => re.test(l.text))).length;
}

/** Deterministic checks on the test files in the diff. */
export function checkTests(files, t) {
  const findings = [];
  const sourceChanged = files.some((f) => isSourceFile(f.path) && f.status !== 'deleted');
  for (const f of files) {
    if (!isTestFile(f.path)) continue;
    if (f.status === 'deleted') {
      findings.push({ scope: 'tests', severity: 'evaluate', file: f.path, key: `test-deleted|${f.path}`, title: t('testDeleted', { file: f.path }) });
      continue;
    }
    const add = addedLines(f);
    const del = removedLines(f);

    const removedCases = count(del, TEST_CASE) - count(add, TEST_CASE);
    if (removedCases > 0 && f.status !== 'added') {
      findings.push({ scope: 'tests', severity: 'evaluate', file: f.path, key: `tests-removed|${f.path}`, title: t('testCasesRemoved', { n: removedCases, file: f.path }) });
    }

    for (const l of add) {
      if (ONLY.some((re) => re.test(l.text))) {
        findings.push({ scope: 'tests', severity: 'blocker', file: f.path, line: l.newLine, key: `only|${f.path}|${l.text.trim()}`, title: t('testOnly', { code: short(l.text) }) });
      } else if (SKIP.some((re) => re.test(l.text))) {
        findings.push({ scope: 'tests', severity: 'evaluate', file: f.path, line: l.newLine, key: `skip|${f.path}|${l.text.trim()}`, title: t('testSkipped', { code: short(l.text) }) });
      }
      if (TAUTOLOGY.some((re) => re.test(l.text))) {
        findings.push({ scope: 'tests', severity: 'blocker', file: f.path, line: l.newLine, key: `tautology|${f.path}|${l.text.trim()}`, title: t('tautology', { code: short(l.text) }) });
      }
    }

    if (f.status !== 'added') {
      const removedAsserts = del.filter((l) => ASSERT.test(l.text)).length - add.filter((l) => ASSERT.test(l.text)).length;
      if (removedAsserts > 0) {
        findings.push({ scope: 'tests', severity: 'evaluate', file: f.path, key: `asserts-removed|${f.path}`, title: t('assertionsRemoved', { n: removedAsserts, file: f.path }) });
      }
    }

    // Expected value changed in the same assertion while the code under test also changed.
    if (sourceChanged && f.status !== 'added') {
      let reported = 0;
      for (const h of f.hunks) {
        const dels = h.lines.filter((l) => l.type === 'del' && MATCHER.test(l.text));
        const adds = h.lines.filter((l) => l.type === 'add' && MATCHER.test(l.text));
        for (const a of adds) {
          const key = a.text.split(MATCHER)[0].trim();
          const twin = dels.find((d) => d.text.split(MATCHER)[0].trim() === key && d.text.trim() !== a.text.trim());
          if (twin && key && reported < 3) {
            reported++;
            findings.push({
              scope: 'tests',
              severity: 'evaluate',
              file: f.path,
              line: a.newLine,
              key: `expectation|${f.path}|${a.text.trim()}`,
              title: t('expectationChanged', { code: `${short(twin.text)} → ${short(a.text)}` }),
            });
          }
        }
      }
    }
  }
  return findings;
}

export const _patterns = { TEST_CASE, ONLY, SKIP, TAUTOLOGY, ASSERT };
