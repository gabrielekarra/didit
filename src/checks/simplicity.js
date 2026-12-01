import path from 'node:path';
import { addedLines, isSourceFile, langOf } from '../diff.js';
import { showFile } from '../git.js';

const GENERATED = /(^|\/)(dist|build|out|generated|vendor|node_modules|\.next|coverage)\/|\.min\.[jc]ss?$|\.lock$|-lock\.(json|yaml)$/;

const DEBUG_STRONG = {
  js: [/^\s*debugger\s*;?\s*$/],
  py: [/\bbreakpoint\(\s*\)/, /\bpdb\.set_trace\(\s*\)/, /\bipdb\.set_trace\(/],
  rb: [/\bbinding\.(pry|irb)\b/, /^\s*byebug\b/],
  php: [/\b(dd|dump|var_dump)\s*\(/],
  rs: [/\bdbg!\s*\(/],
};
const DEBUG_WEAK = {
  js: [/\bconsole\.(log|debug|trace|dir)\s*\(/],
  py: [/^\s*print\s*\(/],
  java: [/System\.(out|err)\.print(ln)?\s*\(/, /\.printStackTrace\(\s*\)/],
  go: [/^\s*fmt\.Print(ln|f)?\s*\(/],
  cs: [/Console\.Write(Line)?\s*\(/],
};
const TODO = /(\/\/|#|\/\*|\*|<!--)\s*(TODO|FIXME|XXX|HACK)\b/;
const CODE_BODY = String.raw`(const |let |var |return\b|if\s*\(|for\s*\(|while\s*\(|import |from \S+ import|def |class |public |private |await |[\w.$]+\s*\([^)]*\)\s*;\s*$|[\w.$\[\]]+\s*=\s*[^=].*;\s*$)`;
const COMMENTED_CODE_SLASH = new RegExp(String.raw`^\s*\/\/\s*` + CODE_BODY);
const COMMENTED_CODE_HASH = new RegExp(String.raw`^\s*#\s*(import |from \S+ import|def |class |return\b|if .+:\s*$|for .+:\s*$|[\w.\[\]]+\s*=\s*[^=].*$|[\w.]+\([^)]*\)\s*$)`);

function commentedCode(lang, text) {
  if (lang === 'py' || lang === 'rb') return COMMENTED_CODE_HASH.test(text);
  return COMMENTED_CODE_SLASH.test(text);
}

function short(code) {
  const s = code.trim();
  return s.length > 90 ? s.slice(0, 87) + '…' : s;
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function jsonDeps(root, from, toTree, file, sections) {
  const before = parseJson(showFile(root, from, file) || '{}') || {};
  const after = parseJson(showFile(root, toTree, file) || '{}') || {};
  const added = [];
  for (const s of sections) {
    const a = after[s] || {};
    const b = before[s] || {};
    for (const name of Object.keys(a)) if (!(name in b)) added.push(name);
  }
  return added;
}

/** New dependencies, by ecosystem. */
export function newDependencies(root, files, from, toTree) {
  const deps = [];
  for (const f of files) {
    if (f.status === 'deleted') continue;
    const base = path.basename(f.path);
    const add = addedLines(f).map((l) => l.text);
    if (base === 'package.json') {
      deps.push(...jsonDeps(root, from, toTree, f.path, ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']));
    } else if (base === 'composer.json') {
      deps.push(...jsonDeps(root, from, toTree, f.path, ['require', 'require-dev']));
    } else if (/^requirements.*\.(txt|in)$/.test(base)) {
      for (const l of add) {
        const m = /^\s*([A-Za-z0-9_.\-\[\]]+)\s*([<>=~!;]|$)/.exec(l);
        if (m && !l.trim().startsWith('#') && !l.trim().startsWith('-')) deps.push(m[1]);
      }
    } else if (base === 'pyproject.toml' || base === 'Cargo.toml') {
      for (const l of add) {
        const m = /^\s*"([A-Za-z0-9_.\-\[\]]+)\s*[<>=~!;"]/.exec(l) || /^\s*([A-Za-z0-9_.-]+)\s*=\s*["{]/.exec(l);
        if (m && !/^(name|version|description|edition|python|authors|license|readme|requires-python)$/.test(m[1])) deps.push(m[1]);
      }
    } else if (base === 'pom.xml') {
      const hunksWithDependency = f.hunks.filter((h) => h.lines.some((l) => l.type === 'add' && /<dependency>/.test(l.text)));
      for (const h of hunksWithDependency) {
        for (const l of h.lines) {
          const m = l.type === 'add' && /<artifactId>([^<]+)<\/artifactId>/.exec(l.text);
          if (m) deps.push(m[1]);
        }
      }
    } else if (/^build\.gradle(\.kts)?$/.test(base)) {
      for (const l of add) {
        const m = /\b(implementation|api|compile|compileOnly|runtimeOnly|testImplementation|kapt|ksp)\s*\(?\s*['"]([^'"]+)['"]/.exec(l);
        if (m) deps.push(m[2]);
      }
    } else if (base === 'go.mod') {
      for (const l of add) {
        const m = /^\s*(?:require\s+)?([\w.\-]+\.[\w.\-/]+)\s+v\d/.exec(l);
        if (m) deps.push(m[1]);
      }
    } else if (base === 'Gemfile') {
      for (const l of add) {
        const m = /^\s*gem\s+['"]([^'"]+)['"]/.exec(l);
        if (m) deps.push(m[1]);
      }
    }
  }
  return [...new Set(deps)];
}

/** Leftovers and new dependencies. The judgement calls (simplest version, patterns) are the reviewer's. */
export function checkSimplicity(root, files, from, toTree, t) {
  const findings = [];
  for (const name of newDependencies(root, files, from, toTree)) {
    findings.push({ scope: 'simplicity', severity: 'evaluate', key: `dependency|${name}`, title: t('newDependency', { name }) });
  }
  let leftovers = 0;
  const MAX_LEFTOVERS = 8;
  for (const f of files) {
    if (f.status === 'deleted' || GENERATED.test(f.path) || !isSourceFile(f.path)) continue;
    const lang = langOf(f.path);
    for (const l of addedLines(f)) {
      if (leftovers >= MAX_LEFTOVERS) break;
      if ((DEBUG_STRONG[lang] || []).some((re) => re.test(l.text))) {
        findings.push({ scope: 'simplicity', severity: 'evaluate', file: f.path, line: l.newLine, key: `debug|${f.path}|${l.text.trim()}`, title: t('leftoverDebug', { code: short(l.text) }) });
        leftovers++;
      } else if ((DEBUG_WEAK[lang] || []).some((re) => re.test(l.text))) {
        findings.push({ scope: 'simplicity', severity: 'minor', file: f.path, line: l.newLine, key: `debug|${f.path}|${l.text.trim()}`, title: t('leftoverDebug', { code: short(l.text) }) });
        leftovers++;
      } else if (TODO.test(l.text)) {
        findings.push({ scope: 'simplicity', severity: 'minor', file: f.path, line: l.newLine, key: `todo|${f.path}|${l.text.trim()}`, title: t('leftoverTodo', { code: short(l.text) }) });
        leftovers++;
      } else if (commentedCode(lang, l.text)) {
        findings.push({ scope: 'simplicity', severity: 'minor', file: f.path, line: l.newLine, key: `commented|${f.path}|${l.text.trim()}`, title: t('leftoverCommented', { code: short(l.text) }) });
        leftovers++;
      }
    }
  }
  return findings;
}
