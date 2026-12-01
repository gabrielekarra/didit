import fs from 'node:fs';
import path from 'node:path';
import { checkClaims } from './checks/claims.js';
import { riskAreas } from './checks/risk.js';
import { checkSimplicity } from './checks/simplicity.js';
import { checkTests } from './checks/tests.js';
import { runDeep } from './deep/index.js';
import { diffStats, parseDiff } from './diff.js';
import { FINDINGS_SCHEMA, VERIFY_SCHEMA, runReviewer } from './engine.js';
import { diffBetween, ensureExcluded, resolveBase, snapshot } from './git.js';
import { makeT, resolveLanguage } from './i18n.js';
import { renderReport } from './render.js';
import { dismissedIds, readRules } from './rules.js';
import { fill, loadScopes, readPrompt } from './scopes.js';
import { pool, readText, runAsync, sha, truncate } from './util.js';

const LANGUAGE_NAMES = { en: 'English', it: 'Italian', es: 'Spanish', fr: 'French', de: 'German', pt: 'Portuguese' };
const SEVERITIES = ['blocker', 'evaluate', 'minor'];
const DIFF_INLINE_LIMIT = 120_000;

/** Everything about the current change, without running any reviewer. */
export function collectChange(root, config) {
  ensureExcluded(root);
  const base = resolveBase(root, config.base);
  const tree = snapshot(root);
  const diffText = base.mergeBase ? diffBetween(root, base.mergeBase, tree) : '';
  const files = parseDiff(diffText);
  return { base, tree, diffText, files, hash: sha(`${base.mergeBase}:${tree}`, 16) };
}

function formatRequests(requests) {
  if (!requests || !requests.length) return '';
  const recent = requests.slice(-8);
  return recent
    .map((r, i) => `### Message ${i + 1}${i === recent.length - 1 ? ' (latest)' : ''}\n${truncate(r, 6000)}`)
    .join('\n\n');
}

function formatReceipt(receipt) {
  if (!receipt) return '';
  const part = (title, list) => (list.length ? `${title}:\n${list.map((x, i) => `  [${i}] ${x}`).join('\n')}` : '');
  return [part('done', receipt.done), part('tested', receipt.tested), part('not tested (declared)', receipt.untested), part('next', receipt.next)]
    .filter(Boolean)
    .join('\n');
}

function formatStats(stats, base) {
  return [
    `Base: ${base.ref || '(no commits)'} (${(base.mergeBase || '').slice(0, 10)}), working tree included`,
    `${stats.files} files, +${stats.added} −${stats.removed}`,
    stats.newFiles.length ? `New files: ${stats.newFiles.join(', ')}` : '',
    stats.deletedFiles.length ? `Deleted: ${stats.deletedFiles.join(', ')}` : '',
    stats.renamed.length ? `Renamed: ${stats.renamed.join(', ')}` : '',
    `Source files: ${stats.sources.join(', ') || 'none'}`,
    `Test files: ${stats.tests.join(', ') || 'none'}`,
  ]
    .filter(Boolean)
    .join('\n');
}

function formatFindings(list) {
  if (!list.length) return '';
  return list
    .map((f) => `- [${f.id || '-'}] ${f.severity} · ${f.file ? `${f.file}${f.line ? ':' + f.line : ''} · ` : ''}${f.title}${f.detail ? ` — ${f.detail}` : ''}`)
    .join('\n');
}

function projectRules(root, config) {
  const parts = [];
  for (const rel of config.projectDocs || []) {
    const text = readText(path.join(root, rel));
    if (text.trim()) parts.push(`### ${rel}\n${truncate(text.trim(), 8000)}`);
  }
  const rules = readRules(root);
  if (rules) parts.push(`### .didit/rules.md\n${truncate(rules, 8000)}`);
  return parts.join('\n\n');
}

function normalizeFinding(raw, scope) {
  if (!raw || typeof raw.title !== 'string' || !raw.title.trim()) return null;
  let severity = SEVERITIES.includes(raw.severity) ? raw.severity : 'minor';
  // Simplicity alone never blocks.
  if (scope === 'simplicity' && severity === 'blocker') severity = 'evaluate';
  return {
    scope,
    severity,
    file: typeof raw.file === 'string' && raw.file.trim() ? raw.file.trim().replace(/^\.\//, '') : undefined,
    line: Number.isInteger(raw.line) && raw.line > 0 ? raw.line : undefined,
    title: raw.title.trim(),
    detail: typeof raw.detail === 'string' && raw.detail.trim() ? raw.detail.trim() : undefined,
    fix: typeof raw.fix === 'string' && raw.fix.trim() ? raw.fix.trim() : undefined,
    evidence: typeof raw.evidence === 'string' && raw.evidence.trim() ? raw.evidence.trim() : undefined,
    source: 'llm',
  };
}

export function assignId(f) {
  // Automatic findings have a language-independent key, so ids survive a change of language.
  f.id = sha(f.key ? `${f.scope}|${f.key}` : `${f.scope}|${f.file || ''}|${f.title}`, 5);
  return f;
}

function dedupe(findings) {
  const out = [];
  for (const f of findings) {
    const twin = out.find(
      (o) => o.id === f.id || (f.file && o.file === f.file && o.line && f.line && Math.abs(o.line - f.line) <= 2 && o.severity === f.severity && o.scope !== f.scope),
    );
    if (!twin) out.push(f);
    else if (SEVERITIES.indexOf(f.severity) < SEVERITIES.indexOf(twin.severity)) Object.assign(twin, f);
  }
  return out;
}

/** The few lines of a test run that say what failed, not the whole log. */
export function failureExcerpt(output, max = 12) {
  const lines = String(output || '').split('\n').map((l) => l.replace(/\s+$/, '')).filter(Boolean);
  const telling = lines.filter((l) =>
    /(✖|✗|×|\bFAIL(ED)?\b|\bnot ok\b|\bfail(ed|ing|ure)?\b|AssertionError|Error:|Exception|Traceback|expected|received|actual)/i.test(l) &&
    !/^\s*#\s*(fail|pass|tests|suites|skipped|todo|cancelled|duration)/i.test(l),
  );
  const picked = (telling.length ? telling : lines.slice(-max)).slice(0, max);
  return picked.map((l) => (l.length > 160 ? l.slice(0, 157) + '…' : l)).join('\n');
}

async function runTestCommand(root, config) {
  const cmd = config.testCommand;
  const res = await runAsync(cmd, { cwd: root, timeoutMs: (config.timeouts.testSeconds || 600) * 1000, env: { CI: '1', DIDIT_REVIEWER: '1' } });
  return { cmd, code: res.code, timedOut: res.timedOut, ms: res.ms, output: failureExcerpt(res.stdout + '\n' + res.stderr) };
}

/**
 * Run the whole review. Options:
 *  mode: 'hook' | 'manual'; receipt; requests; timeline; previous (findings of the last round);
 *  llm (default true); runTests (default true); deep; scopes (override list).
 */
export async function review(root, config, opts = {}) {
  const started = Date.now();
  const change = opts.change || collectChange(root, config);
  const { base, tree, files, diffText } = change;
  const lastRequest = (opts.requests || []).slice(-1)[0] || '';
  const receiptText = opts.receipt ? [...opts.receipt.done, ...opts.receipt.tested].join('\n') : '';
  const lang = resolveLanguage(config.language, lastRequest, (opts.requests || []).join('\n'), receiptText) || opts.fallbackLanguage || 'en';
  const t = makeT(lang, (config.labels || {})[lang] || {});

  const result = {
    language: lang,
    base,
    hash: change.hash,
    empty: files.length === 0,
    findings: [],
    verified: [],
    declaredUntested: opts.receipt ? opts.receipt.untested : [],
    agentNext: opts.receipt ? opts.receipt.next : [],
    errors: [],
    scopesRun: [],
    llmAgents: 0,
    cost: 0,
    ms: 0,
    testRun: null,
    testsSkippedReason: null,
  };
  if (result.empty) {
    result.ms = Date.now() - started;
    result.text = t('nothingToReview');
    result.blocking = false;
    return result;
  }

  // 1. Deterministic checks.
  const stats = diffStats(files);
  const areas = riskAreas(files);
  const auto = [
    ...checkTests(files, t),
    ...checkSimplicity(root, files, base.mergeBase, tree, t),
  ];
  const claims = checkClaims(opts.receipt, opts.timeline, files, t);
  auto.push(...claims.findings);
  result.verified.push(...claims.verified);

  // 2. didit runs the tests itself.
  if (opts.runTests !== false && config.testCommand) {
    result.testRun = await runTestCommand(root, config);
    if (result.testRun.timedOut) {
      auto.push({ scope: 'tests', severity: 'evaluate', key: 'test-run', title: t('testsTimeout', { cmd: config.testCommand, time: `${config.timeouts.testSeconds}s` }) });
    } else if (result.testRun.code !== 0) {
      auto.push({ scope: 'tests', severity: 'blocker', key: 'test-run', title: t('testsFail', { cmd: config.testCommand, code: result.testRun.code }), detail: result.testRun.output });
    }
  } else if (!config.testCommand) {
    result.testsSkippedReason = 'no-command';
  }

  // 3. Deep mode: regression test against the base, mutation testing on the changed lines.
  if (opts.deep) {
    const deep = await runDeep(root, config, change, { t, requests: opts.requests || [], bugfix: opts.bugfix });
    auto.push(...deep.findings);
    result.verified.push(...deep.verified);
  }

  for (const f of auto) {
    f.source = f.source || 'auto';
    assignId(f);
  }

  // 4. Reviewers, one process each, in parallel.
  let llmFindings = [];
  const previous = (opts.previous || []).filter((f) => f && f.id);
  const previousLlm = previous.filter((f) => f.source === 'llm');
  const previousVerdicts = new Map();
  if (opts.llm !== false) {
    const scopes = loadScopes(root, config).filter((s) => {
      if (opts.scopes && !opts.scopes.includes(s.name)) return false;
      if (s.when === 'risk') return areas.length > 0;
      if (s.when === 'previous') return previousLlm.length > 0;
      if (s.name === 'request') return Boolean(lastRequest || opts.receipt);
      return true;
    });
    const template = readPrompt('reviewer');
    const vars = {
      language: LANGUAGE_NAMES[lang] || lang,
      requests: formatRequests(opts.requests),
      receipt: formatReceipt(opts.receipt),
      auto_findings: formatFindings(auto),
      stats: formatStats(stats, base),
      risk_areas: areas.map((a) => `- ${a.kind}: ${a.files.join(', ')}`).join('\n'),
      rules: projectRules(root, config),
      previous: formatFindings(previousLlm),
      diff: diffText.length <= DIFF_INLINE_LIMIT ? '```diff\n' + diffText + '\n```' : writeDiffFile(root, diffText),
    };
    const answers = await pool(scopes, config.concurrency || 5, async (scope) => {
      const prompt = fill(template, { ...vars, scope_title: scope.title, scope_body: scope.body });
      const model = scope.model || config.models[scope.name] || config.models.default;
      const res = await runReviewer({ root, config, prompt, schema: FINDINGS_SCHEMA, model });
      return { scope, res };
    });
    for (const { scope, res } of answers) {
      result.scopesRun.push({ name: scope.name, label: scope.origin === 'project' ? scope.label || scope.name : null });
      result.llmAgents++;
      result.cost += res.cost || 0;
      if (!res.ok) {
        result.errors.push(t('reviewerFailed', { scope: scope.name, error: res.error }));
        continue;
      }
      const data = res.data || {};
      for (const raw of Array.isArray(data.findings) ? data.findings : []) {
        const f = normalizeFinding(raw, scope.name);
        if (f) llmFindings.push(assignId(f));
      }
      applyClaims(result, opts.receipt, data.claims, scope.name, llmFindings, t);
      applyPrevious(data.previous, previousVerdicts);
    }

    // 5. A separate reviewer tries to disprove every model-written finding.
    if (config.verify !== false && llmFindings.length) {
      const prompt = fill(readPrompt('verify'), {
        language: LANGUAGE_NAMES[lang] || lang,
        stats: formatStats(stats, base),
        findings: formatFindings(llmFindings),
        diff: vars.diff,
      });
      const res = await runReviewer({ root, config, prompt, schema: VERIFY_SCHEMA, model: config.models.verify || config.models.default });
      result.llmAgents++;
      result.cost += res.cost || 0;
      if (res.ok && Array.isArray(res.data.verdicts)) {
        const byId = new Map(res.data.verdicts.map((v) => [v.id, v]));
        llmFindings = llmFindings.filter((f) => {
          const v = byId.get(f.id);
          if (!v) return true;
          if (v.keep === false) return false;
          if (v.severity && SEVERITIES.indexOf(v.severity) > SEVERITIES.indexOf(f.severity)) f.severity = v.severity;
          return true;
        });
      }
    }
  }

  // 6. Merge, drop what the team dismissed. When a reviewer read the code and confirmed a
  // "done" item, it wins over the file-name heuristic for that same item.
  // Likewise, when the reviewer already reported the item as not done, the heuristic finding is a duplicate.
  const judged = new Set(result.verified.filter((v) => v.claim && v.claim.kind === 'done').map((v) => v.claim.index));
  for (const f of llmFindings) if (f.claim && f.claim.kind === 'done') judged.add(f.claim.index);
  const autoKept = auto.filter((f) => !(f.claim && f.claim.kind === 'done' && judged.has(f.claim.index)));
  const dismissed = dismissedIds(root);
  result.findings = dedupe([...autoKept, ...llmFindings]).filter((f) => !dismissed.has(f.id));
  settlePrevious(result, previous.filter((p) => !dismissed.has(p.id)), previousVerdicts, t);
  result.scopesRun.push({ name: 'auto' });
  result.ms = Date.now() - started;
  result.blocking = result.findings.some((f) => (config.blockOn || ['blocker']).includes(f.severity));
  result.text = renderReport(result, t, opts.mode || 'manual');
  result.t = t;
  return result;
}

function writeDiffFile(root, diffText) {
  const dir = path.join(root, '.didit', '.state');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'review.diff');
  fs.writeFileSync(file, diffText);
  return `The diff is large: read it from \`.didit/.state/review.diff\` (use Read with offset/limit).`;
}

function applyClaims(result, receipt, claims, scopeName, findings, t) {
  if (!receipt || !Array.isArray(claims)) return;
  for (const c of claims) {
    const list = c.kind === 'done' ? receipt.done : c.kind === 'tested' ? receipt.tested : null;
    if (!list || !Number.isInteger(c.index) || !list[c.index]) continue;
    const item = list[c.index];
    if (c.status === 'verified') {
      if (!result.verified.some((v) => v.claim && v.claim.kind === c.kind && v.claim.index === c.index)) {
        result.verified.push({ claim: { kind: c.kind, index: c.index }, text: item });
      }
    } else if (c.status === 'not_done' || c.status === 'partial') {
      const already = findings.some((f) => f.scope === scopeName && f.title.includes(item.slice(0, 30)));
      if (!already) {
        findings.push(
          assignId({
            scope: scopeName,
            severity: c.status === 'not_done' ? 'blocker' : 'evaluate',
            title: `"${item}"${c.note ? `: ${c.note}` : ''}`,
            source: 'llm',
            claim: { kind: c.kind, index: c.index },
          }),
        );
      }
    }
  }
}

function applyPrevious(verdicts, previousVerdicts) {
  if (!Array.isArray(verdicts)) return;
  for (const v of verdicts) {
    if (v && typeof v.id === 'string' && (v.status === 'resolved' || v.status === 'open')) previousVerdicts.set(v.id, v);
  }
}

/**
 * Previous findings: an automatic one is fixed when the check no longer finds it; a reviewer's one
 * when the "previous" reviewer says so and nobody reports it again. Open ones not re-reported come back.
 */
function settlePrevious(result, previous, previousVerdicts, t) {
  const current = new Set(result.findings.map((f) => f.id));
  const seen = new Set();
  for (const p of previous) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    if (current.has(p.id)) continue;
    const verdict = previousVerdicts.get(p.id);
    if (p.source !== 'llm' || (verdict && verdict.status === 'resolved')) {
      result.verified.push({ text: t('previousResolved', { title: p.title }) });
    } else if (verdict && verdict.status === 'open') {
      result.findings.push({ ...p, detail: verdict.note || p.detail });
    }
  }
}
