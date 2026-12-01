import path from 'node:path';
import { extractCommand, extractFiles } from '../receipt.js';
import { checkCommandClaim } from '../transcript.js';

function fileInDiff(name, files) {
  const n = name.replace(/\\/g, '/');
  return files.some((f) => {
    const p = f.path || '';
    return p === n || p.endsWith('/' + n) || (!n.includes('/') && path.posix.basename(p) === n) || (f.oldPath && f.oldPath.endsWith(n));
  });
}

/**
 * Check what the agent says against facts didit can establish without a model:
 * the files it says it changed and the commands it says it ran.
 */
export function checkClaims(receipt, timeline, files, t) {
  const findings = [];
  const verified = [];
  if (!receipt) return { findings, verified };

  receipt.done.forEach((item, index) => {
    const named = extractFiles(item);
    const missing = named.filter((n) => !fileInDiff(n, files));
    if (named.length && missing.length === named.length) {
      findings.push({ scope: 'request', severity: 'evaluate', claim: { kind: 'done', index }, key: `claim-file|${missing.join(',')}`, title: t('claimFileMissing', { file: missing.join(', ') }) });
    }
  });

  const haveTimeline = Array.isArray(timeline) && timeline.length > 0;
  const delegated = haveTimeline && timeline.some((s) => s.kind === 'delegate');
  receipt.tested.forEach((item, index) => {
    const cmd = extractCommand(item);
    if (!cmd || !haveTimeline) return;
    const status = checkCommandClaim(timeline, cmd);
    const claim = { kind: 'tested', index };
    if (status === 'ok') verified.push({ claim, text: t('claimCmdOk', { cmd }) });
    else if (status === 'failed') findings.push({ scope: 'tests', severity: 'blocker', claim, key: `claim-cmd|${cmd}`, title: t('claimCmdFailed', { cmd }) });
    else if (status === 'before_edit') findings.push({ scope: 'tests', severity: 'evaluate', claim, key: `claim-cmd|${cmd}`, title: t('claimCmdBeforeEdit', { cmd }) });
    else findings.push({ scope: 'tests', severity: delegated ? 'evaluate' : 'blocker', claim, key: `claim-cmd|${cmd}`, title: t('claimCmdNotRun', { cmd }) });
  });
  return { findings, verified };
}
