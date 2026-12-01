import fs from 'node:fs';
import path from 'node:path';
import { isTestFile } from '../diff.js';
import { showFile } from '../git.js';
import { runAsync, tail } from '../util.js';
import { openWorktree } from './worktree.js';

const BUGFIX_WORDS =
  /\b(fix|fixes|fixed|bug|bugfix|hotfix|regression|crash|broken|errore|bug|correggi|correggere|sistema(re)? (il|la|lo|un)|non funziona|rotto|arregla|arreglar|corrige|corregir|corriger|fehler|beheben|behebe|kaputt|consert(a|ar)|corrig(e|ir)|quebrad[oa])\b/i;

export function looksLikeBugfix(requests) {
  return requests.some((r) => BUGFIX_WORDS.test(r));
}

function quote(p) {
  return /^[\w./@+-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`;
}

/**
 * The new or changed tests must fail on the base commit (without the fix) and pass on the change.
 * Otherwise they do not catch the bug.
 */
export async function regressionCheck(root, config, change, headCommit, t) {
  const command = config.deep.regressionCommand;
  const tests = change.files.filter((f) => isTestFile(f.path) && f.status !== 'deleted').map((f) => f.path);
  if (!command || !tests.length || !change.base.mergeBase || change.base.mergeBase.length !== 40) return { findings: [], verified: [] };
  const filesArg = tests.map(quote).join(' ');
  const cmd = command.replaceAll('{files}', filesArg);
  const timeoutMs = (config.timeouts.testSeconds || 600) * 1000;
  const env = { CI: '1', DIDIT_REVIEWER: '1' };

  const baseWt = openWorktree(root, change.base.mergeBase, config.deep.linkPaths);
  const headWt = openWorktree(root, headCommit, config.deep.linkPaths);
  try {
    for (const rel of tests) {
      const content = showFile(root, change.tree, rel);
      if (content === null) continue;
      const dst = path.join(baseWt.dir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, content);
    }
    // One after the other: tests may share ports, databases or temp folders.
    const onHead = await runAsync(cmd, { cwd: headWt.dir, env, timeoutMs });
    const onBase = await runAsync(cmd, { cwd: baseWt.dir, env, timeoutMs });
    const list = tests.join(', ');
    if (onHead.code !== 0) {
      return {
        findings: [{ scope: 'tests', severity: 'blocker', key: `regression-head|${list}`, title: `${t('regressionHeadFails')} (${list})`, detail: tail(onHead.stdout + '\n' + onHead.stderr, 20) }],
        verified: [],
      };
    }
    if (onBase.code === 0) {
      return { findings: [{ scope: 'tests', severity: 'blocker', key: `regression-base|${list}`, title: `${t('regressionNotCatching')} (${list})` }], verified: [] };
    }
    return { findings: [], verified: [{ text: `${t('regressionOk')} (${list})` }] };
  } finally {
    baseWt.close();
    headWt.close();
  }
}
