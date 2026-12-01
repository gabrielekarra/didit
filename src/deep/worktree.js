import fs from 'node:fs';
import path from 'node:path';
import { addWorktree, removeWorktree } from '../git.js';

/**
 * A throwaway checkout of a commit, with the project's installed dependencies linked in
 * (node_modules, .venv, …) so tests can run there. The user's working tree is never touched.
 */
export function openWorktree(root, commit, linkPaths = []) {
  const dir = addWorktree(root, commit);
  for (const rel of linkPaths) {
    const src = path.join(root, rel);
    const dst = path.join(dir, rel);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      try {
        fs.symlinkSync(src, dst, process.platform === 'win32' ? 'junction' : 'dir');
      } catch {
        /* best effort */
      }
    }
  }
  return {
    dir,
    close: () => removeWorktree(root, dir),
  };
}
