import fs from 'node:fs';
import path from 'node:path';
import { addedLines, isSourceFile, langOf } from '../diff.js';
import { runAsync } from '../util.js';

const HASH_COMMENT = new Set(['py', 'rb', 'ex']);

/** Blank out string contents and comments, keeping positions, so operators are only found in code. */
export function maskCode(line, lang) {
  let out = '';
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\') {
        out += '  ';
        i++;
        continue;
      }
      if (c === quote) {
        quote = null;
        out += c;
      } else out += ' ';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      out += c;
      continue;
    }
    if (HASH_COMMENT.has(lang) ? c === '#' : c === '/' && line[i + 1] === '/') {
      out += ' '.repeat(line.length - i);
      break;
    }
    out += c;
  }
  return out;
}

const SKIP_LINE = /^\s*($|\/\/|#|\*|\/\*|import\b|from\s+\S+\s+import|package\b|using\b|export\s+\{|@\w+|[{}()\[\];,]+\s*$)/;
const LOGGING = /\b(console\.\w+|logger\.\w+|log\.\w+|print|System\.out)\s*\(/;

// [name, pattern on masked code, replacement]. Patterns avoid =>, ->, generics and shifts.
const OPERATORS = [
  ['===', /===/, '!=='],
  ['!==', /!==/, '==='],
  ['==', /(?<![=!<>])==(?!=)/, '!='],
  ['!=', /!=(?!=)/, '=='],
  ['<=', /<=/, '<'],
  ['>=', />=/, '>'],
  ['<', /(?<![<-])\s<\s(?![<=])/, ' <= '],
  ['>', /(?<![-=>])\s>\s(?![>=])/, ' >= '],
  ['&&', /&&/, '||'],
  ['||', /\|\|/, '&&'],
  [' and ', /\sand\s/, ' or '],
  [' or ', /\sor\s/, ' and '],
  ['true', /\btrue\b/, 'false'],
  ['false', /\bfalse\b/, 'true'],
  ['True', /\bTrue\b/, 'False'],
  ['False', /\bFalse\b/, 'True'],
  [' + ', /\s\+\s/, ' - '],
  [' - ', /\s-\s/, ' + '],
];

const CALL_STATEMENT = /^\s*(await\s+)?[\w.$\[\]'"]+(\.[\w$]+)*\s*\(.*\)\s*;?\s*$/;

/** Simple mutants for one changed line: flipped operators and, for call statements, removal. */
export function mutantsForLine(text, lang) {
  if (SKIP_LINE.test(text) || LOGGING.test(text)) return [];
  const masked = maskCode(text, lang);
  const out = [];
  const jsxOrGeneric = /<\/?[A-Za-z]/.test(masked) || /\w<[\w\s,.\[\]|]+>/.test(masked);
  for (const [name, re, rep] of OPERATORS) {
    if (jsxOrGeneric && (name === '<' || name === '>' || name === '<=' || name === '>=')) continue;
    const m = re.exec(masked);
    if (!m) continue;
    const mutated = text.slice(0, m.index) + rep + text.slice(m.index + m[0].length);
    if (mutated !== text) out.push({ from: m[0].trim() || m[0], to: rep.trim() || rep, text: mutated });
  }
  if (CALL_STATEMENT.test(masked) && !/^\s*(return|if|for|while|switch|const|let|var|def|class)\b/.test(text)) {
    const indent = /^\s*/.exec(text)[0];
    out.push({ from: text.trim(), to: lang === 'py' ? 'pass' : '(removed)', text: lang === 'py' ? `${indent}pass` : '' });
  }
  return out;
}

/** Pick up to `max` mutants spread across the changed lines (round-robin by line). */
export function planMutants(files, max) {
  const perLine = [];
  for (const f of files) {
    if (f.status === 'deleted' || !isSourceFile(f.path)) continue;
    const lang = langOf(f.path);
    for (const l of addedLines(f)) {
      const ms = mutantsForLine(l.text, lang);
      if (ms.length) perLine.push(ms.map((m) => ({ ...m, file: f.path, line: l.newLine, original: l.text })));
    }
  }
  const plan = [];
  for (let round = 0; plan.length < max; round++) {
    let added = false;
    for (const ms of perLine) {
      if (ms[round] && plan.length < max) {
        plan.push(ms[round]);
        added = true;
      }
    }
    if (!added) break;
  }
  return plan;
}

/**
 * Break the new code on purpose, one change at a time, in a throwaway worktree, and see whether
 * the tests notice. A mutant "survives" when the tests still pass.
 */
export async function mutationTest(config, change, worktreeDir, t) {
  const command = config.deep.mutationCommand || config.testCommand;
  if (!command) return { findings: [], verified: [] };
  const plan = planMutants(change.files, config.deep.maxMutants || 20);
  if (!plan.length) return { findings: [], verified: [] };
  const timeoutMs = (config.timeouts.testSeconds || 600) * 1000;
  const env = { CI: '1', DIDIT_REVIEWER: '1' };
  const budgetMs = (config.deep.maxSeconds || 900) * 1000;
  const started = Date.now();

  const clean = await runAsync(command, { cwd: worktreeDir, env, timeoutMs });
  if (clean.code !== 0) return { findings: [], verified: [], skipped: 'tests fail before mutation' };

  const survivors = [];
  let tried = 0;
  for (const m of plan) {
    if (Date.now() - started > budgetMs) break;
    const file = path.join(worktreeDir, m.file);
    const original = fs.readFileSync(file, 'utf8');
    const lines = original.split('\n');
    if (lines[m.line - 1] !== m.original) continue;
    lines[m.line - 1] = m.text;
    fs.writeFileSync(file, lines.join('\n'));
    try {
      const res = await runAsync(command, { cwd: worktreeDir, env, timeoutMs: Math.min(timeoutMs, Math.max(30_000, clean.ms * 3)) });
      tried++;
      // Failing or hanging tests both mean the mutant was noticed.
      if (res.code === 0 && !res.timedOut) survivors.push(m);
    } finally {
      fs.writeFileSync(file, original);
    }
  }
  if (!tried) return { findings: [], verified: [] };
  const killed = tried - survivors.length;
  const summary = t('mutationSummary', { total: tried, killed });
  if (!survivors.length) return { findings: [], verified: [{ text: summary }] };
  const findings = [{ scope: 'tests', severity: 'evaluate', key: 'mutation-summary', title: summary }];
  for (const s of survivors.slice(0, 5)) {
    findings.push({ scope: 'tests', severity: 'evaluate', file: s.file, line: s.line, key: `mutant|${s.file}|${s.original.trim()}|${s.from}|${s.to}`, title: t('mutationSurvivor', { from: s.from, to: s.to }) });
  }
  return { findings, verified: [] };
}
