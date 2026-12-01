/** Parse `git diff` output into files, hunks and lines with line numbers. */
export function parseDiff(text) {
  const files = [];
  let file = null;
  let hunk = null;
  let oldLine = 0;
  let newLine = 0;
  const lines = String(text || '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
      file = {
        oldPath: m ? m[1] : null,
        path: m ? m[2] : null,
        status: 'modified',
        binary: false,
        hunks: [],
        added: 0,
        removed: 0,
      };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    if (!hunk) {
      if (line.startsWith('new file mode')) file.status = 'added';
      else if (line.startsWith('deleted file mode')) file.status = 'deleted';
      else if (line.startsWith('rename from ')) {
        file.status = 'renamed';
        file.oldPath = line.slice('rename from '.length);
      } else if (line.startsWith('rename to ')) file.path = line.slice('rename to '.length);
      else if (line.startsWith('Binary files ')) file.binary = true;
      else if (line.startsWith('--- ')) {
        const p = line.slice(4);
        if (p !== '/dev/null') file.oldPath = p.replace(/^a\//, '');
      } else if (line.startsWith('+++ ')) {
        const p = line.slice(4);
        if (p !== '/dev/null') file.path = p.replace(/^b\//, '');
      }
    }
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
    if (h) {
      hunk = { oldStart: Number(h[1]), newStart: Number(h[3]), header: h[5].trim(), lines: [] };
      file.hunks.push(hunk);
      oldLine = Number(h[1]);
      newLine = Number(h[3]);
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith('+')) {
      hunk.lines.push({ type: 'add', text: line.slice(1), newLine });
      file.added++;
      newLine++;
    } else if (line.startsWith('-')) {
      hunk.lines.push({ type: 'del', text: line.slice(1), oldLine });
      file.removed++;
      oldLine++;
    } else if (line.startsWith(' ')) {
      hunk.lines.push({ type: 'ctx', text: line.slice(1), oldLine, newLine });
      oldLine++;
      newLine++;
    } else if (line.startsWith('\\')) {
      // "\ No newline at end of file"
    }
  }
  for (const f of files) {
    if (f.status === 'deleted') f.path = f.oldPath;
  }
  return files;
}

export function addedLines(file) {
  return file.hunks.flatMap((h) => h.lines.filter((l) => l.type === 'add'));
}

export function removedLines(file) {
  return file.hunks.flatMap((h) => h.lines.filter((l) => l.type === 'del'));
}

const TEST_PATTERNS = [
  /(^|\/)(__tests__|__test__|tests?|specs?|e2e|integration-tests?)\//i,
  /\.(test|spec|e2e|cy)\.[cm]?[jt]sx?$/i,
  /\.(test|spec)\.(vue|svelte)$/i,
  /(^|\/)test_[^/]*\.py$/i,
  /_test\.(py|go|rb|exs?)$/i,
  /_spec\.rb$/i,
  /(Test|Tests|IT|Spec)\.(java|kt|kts|scala|groovy|cs)$/,
  /(^|\/)src\/test\//,
  /Tests?\.(swift|php)$/,
];

export function isTestFile(p) {
  return TEST_PATTERNS.some((re) => re.test(p));
}

export function isDocFile(p) {
  return /\.(md|mdx|rst|adoc|txt)$/i.test(p) || /(^|\/)docs?\//i.test(p);
}

const LANG_BY_EXT = {
  js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js', mts: 'js', cts: 'js', vue: 'js', svelte: 'js',
  py: 'py',
  java: 'java', kt: 'java', kts: 'java', scala: 'java', groovy: 'java',
  go: 'go', rb: 'rb', rs: 'rs', cs: 'cs', php: 'php', swift: 'swift', ex: 'ex', exs: 'ex',
};

export function langOf(p) {
  const ext = (/\.([a-z0-9]+)$/i.exec(p) || [])[1];
  return ext ? LANG_BY_EXT[ext.toLowerCase()] || null : null;
}

export function isSourceFile(p) {
  return langOf(p) !== null && !isTestFile(p);
}

/** Compact stats used by the reviewers and the simplicity check. */
export function diffStats(files) {
  const stats = { files: files.length, added: 0, removed: 0, newFiles: [], deletedFiles: [], renamed: [], tests: [], sources: [], docs: [] };
  for (const f of files) {
    stats.added += f.added;
    stats.removed += f.removed;
    if (f.status === 'added') stats.newFiles.push(f.path);
    if (f.status === 'deleted') stats.deletedFiles.push(f.path);
    if (f.status === 'renamed') stats.renamed.push(`${f.oldPath} → ${f.path}`);
    if (isTestFile(f.path)) stats.tests.push(f.path);
    else if (isSourceFile(f.path)) stats.sources.push(f.path);
    else if (isDocFile(f.path)) stats.docs.push(f.path);
  }
  return stats;
}
