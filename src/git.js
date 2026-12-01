import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from './util.js';

export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export function git(cwd, args, opts = {}) {
  return run('git', args, { cwd, ...opts }).stdout;
}

export function tryGit(cwd, args, opts = {}) {
  const res = run('git', args, { cwd, allowFail: true, ...opts });
  return res.code === 0 ? res.stdout.trim() : null;
}

export function repoRoot(cwd) {
  return tryGit(cwd, ['rev-parse', '--show-toplevel']);
}

export function hasHead(root) {
  return tryGit(root, ['rev-parse', '--verify', '-q', 'HEAD']) !== null;
}

/** Make sure didit's private state folder never shows up in git status or in the diff. */
export function ensureExcluded(root, pattern = '.didit/.state/') {
  const gitDir = tryGit(root, ['rev-parse', '--git-common-dir']);
  if (!gitDir) return;
  const infoDir = path.resolve(root, gitDir, 'info');
  const exclude = path.join(infoDir, 'exclude');
  fs.mkdirSync(infoDir, { recursive: true });
  const current = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
  if (!current.split(/\r?\n/).includes(pattern)) {
    fs.appendFileSync(exclude, (current && !current.endsWith('\n') ? '\n' : '') + pattern + '\n');
  }
}

function refExists(root, ref) {
  return tryGit(root, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]) !== null;
}

/**
 * Pick the base branch. With "auto", every usual candidate is tried and the one whose
 * merge-base with HEAD is closest wins, so git-flow repos (develop) and trunk repos (main) both work.
 */
export function resolveBase(root, configured = 'auto') {
  if (!hasHead(root)) return { ref: null, mergeBase: EMPTY_TREE };
  if (configured && configured !== 'auto') {
    if (!refExists(root, configured)) throw new Error(`didit: base "${configured}" not found`);
    return { ref: configured, mergeBase: tryGit(root, ['merge-base', 'HEAD', configured]) || EMPTY_TREE };
  }
  const current = tryGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const candidates = [];
  const originHead = tryGit(root, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']);
  if (originHead) candidates.push(originHead);
  for (const name of ['develop', 'main', 'master', 'trunk', 'dev']) {
    candidates.push(name, `origin/${name}`);
  }
  let best = null;
  for (const ref of [...new Set(candidates)]) {
    if (!refExists(root, ref)) continue;
    if (ref === current) continue;
    const mb = tryGit(root, ['merge-base', 'HEAD', ref]);
    if (!mb) continue;
    const distance = Number(tryGit(root, ['rev-list', '--count', `${mb}..HEAD`]) || 0);
    if (!best || distance < best.distance) best = { ref, mergeBase: mb, distance };
  }
  if (best) return { ref: best.ref, mergeBase: best.mergeBase };
  // On the base branch itself (or no candidates): review only what is not committed yet.
  return { ref: 'HEAD', mergeBase: tryGit(root, ['rev-parse', 'HEAD']) };
}

/**
 * Snapshot the working tree (tracked changes + untracked files, .gitignore respected) into a
 * tree object using a temporary index, so the user's real index is never touched.
 */
export function snapshot(root) {
  const tmpIndex = path.join(os.tmpdir(), `didit-index-${process.pid}-${Date.now()}`);
  const env = { GIT_INDEX_FILE: tmpIndex };
  try {
    if (hasHead(root)) git(root, ['read-tree', 'HEAD'], { env });
    else git(root, ['read-tree', '--empty'], { env });
    git(root, ['add', '-A', '--', '.'], { env });
    const tree = git(root, ['write-tree'], { env }).trim();
    return tree;
  } finally {
    fs.rmSync(tmpIndex, { force: true });
  }
}

export function diffBetween(root, from, toTree) {
  return git(root, ['diff', '--no-color', '--no-ext-diff', '-M', '--unified=3', from, toTree]);
}

export function showFile(root, treeish, file) {
  const res = run('git', ['show', `${treeish}:${file}`], { cwd: root, allowFail: true });
  return res.code === 0 ? res.stdout : null;
}

/** Turn a snapshot tree into a commit so it can be checked out in a worktree. */
export function commitTree(root, tree) {
  const args = ['commit-tree', tree, '-m', 'didit snapshot'];
  if (hasHead(root)) args.push('-p', 'HEAD');
  return git(root, args, {
    env: {
      GIT_AUTHOR_NAME: 'didit',
      GIT_AUTHOR_EMAIL: 'didit@localhost',
      GIT_COMMITTER_NAME: 'didit',
      GIT_COMMITTER_EMAIL: 'didit@localhost',
    },
  }).trim();
}

export function addWorktree(root, commit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'didit-wt-'));
  git(root, ['worktree', 'add', '--detach', '--force', dir, commit]);
  return dir;
}

export function removeWorktree(root, dir) {
  run('git', ['worktree', 'remove', '--force', dir], { cwd: root, allowFail: true });
  fs.rmSync(dir, { recursive: true, force: true });
  run('git', ['worktree', 'prune'], { cwd: root, allowFail: true });
}

export function lsTree(root, treeish) {
  const out = tryGit(root, ['ls-tree', '-r', '--name-only', treeish]);
  return out ? out.split('\n').filter(Boolean) : [];
}
