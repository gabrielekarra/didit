import { detectRegressionCommand } from '../config.js';
import { commitTree } from '../git.js';
import { mutationTest } from './mutation.js';
import { looksLikeBugfix, regressionCheck } from './regression.js';
import { openWorktree } from './worktree.js';

/** Deep mode: slower checks that run the tests in throwaway worktrees. */
export async function runDeep(root, config, change, { t, requests, bugfix }) {
  const findings = [];
  const verified = [];
  const deepConfig = {
    ...config,
    deep: { ...config.deep, regressionCommand: config.deep.regressionCommand || detectRegressionCommand(root, config.testCommand) },
  };
  const headCommit = commitTree(root, change.tree);

  if (bugfix === true || (bugfix !== false && looksLikeBugfix(requests))) {
    const r = await regressionCheck(root, deepConfig, change, headCommit, t);
    findings.push(...r.findings);
    verified.push(...r.verified);
  }

  const wt = openWorktree(root, headCommit, config.deep.linkPaths);
  try {
    const m = await mutationTest(deepConfig, change, wt.dir, t);
    findings.push(...m.findings);
    verified.push(...m.verified);
  } finally {
    wt.close();
  }
  return { findings, verified };
}
