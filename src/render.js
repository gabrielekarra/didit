import { formatDuration } from './util.js';

export const ICON = { blocker: '❌', evaluate: '⚠️', minor: '🔹', ok: '✅', declared: '⚪' };
const ORDER = { blocker: 0, evaluate: 1, minor: 2 };

function where(f) {
  if (!f.file) return '';
  return f.line ? `${f.file}:${f.line}` : f.file;
}

function findingLine(f) {
  const loc = where(f);
  let s = `- ${ICON[f.severity]} ${f.title}`;
  if (loc && !f.title.includes(f.file)) s += ` — ${loc}`;
  if (f.id) s += ` [${f.id}]`;
  const extra = [];
  if (f.detail) extra.push(f.detail);
  if (f.fix) extra.push(`→ ${f.fix}`);
  for (const e of extra) s += `\n  ${e.replace(/\n/g, '\n  ')}`;
  return s;
}

/**
 * The plain report: what was checked, what was found, what to do next.
 * `mode` is 'hook' (the agent will act on it) or 'manual' (a person reads it).
 */
export function renderReport(r, t, mode) {
  const lines = [];
  const scopeNames = r.scopesRun.map((s) => s.label || t(`scope_${s.name}`)).filter(Boolean);
  lines.push(`${t('checked')}: ${scopeNames.join(', ')}`);
  lines.push('');
  lines.push(`${t('found')}:`);

  const items = [];
  for (const v of r.verified) items.push(`- ${ICON.ok} ${v.text}`);
  const sorted = [...r.findings].sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  for (const f of sorted) items.push(findingLine(f));
  for (const u of r.declaredUntested) items.push(`- ${ICON.declared} ${t('declaredUntested', { text: u })}`);
  for (const e of r.errors) items.push(`- ${ICON.evaluate} ${e}`);
  if (!items.length) items.push(`- ${ICON.ok} ${t('allGood')}`);
  lines.push(...items);

  lines.push('');
  lines.push(`${t('next')}:`);
  const blockers = r.findings.filter((f) => f.severity === 'blocker').length;
  const toEvaluate = r.findings.filter((f) => f.severity === 'evaluate').length;
  if (blockers) {
    lines.push(`- ${mode === 'hook' ? t('fixBlockersHook') : t('fixBlockersManual')}`);
  } else {
    if (toEvaluate) lines.push(`- ${t('evaluate')}`);
    for (const n of r.agentNext) lines.push(`- ${n}`);
    const minors = r.findings.filter((f) => f.severity === 'minor').length;
    if (!toEvaluate && !r.agentNext.length) lines.push(`- ${minors ? t('onlyMinor') : t('allGood')}`);
  }

  lines.push('');
  const footer = [];
  if (r.llmAgents > 0) footer.push(t('cost', { agents: r.llmAgents, time: formatDuration(r.ms), cost: r.cost.toFixed(2) }));
  else footer.push(t('costNoLlm', { time: formatDuration(r.ms) }));
  if (r.testRun && r.testRun.code === 0 && !r.testRun.timedOut) {
    footer.push(t('testsPass', { cmd: r.testRun.cmd }));
  } else if (!r.testRun && r.testsSkippedReason === 'no-command') {
    footer.push(t('noTestCommand'));
  }
  lines.push(footer.join(' · '));
  return lines.join('\n');
}
