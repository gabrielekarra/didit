import fs from 'node:fs';
import path from 'node:path';
import { readText } from './util.js';

export function rulesFile(root) {
  return path.join(root, '.didit', 'rules.md');
}

const HEADER = `# didit rules

Rules for the reviewers of this repository. Write your own in plain words; \`didit dismiss\` adds lines here.
Commit this file so the whole team shares it.

`;

/** Ids of findings someone dismissed, from lines like "- [dismissed:ab12c] ...". */
export function dismissedIds(root) {
  const ids = new Set();
  for (const m of readText(rulesFile(root)).matchAll(/\[dismissed:([0-9a-f]{4,12})\]/g)) ids.add(m[1]);
  return ids;
}

export function readRules(root) {
  return readText(rulesFile(root)).trim();
}

export function addDismissal(root, finding, reason) {
  const file = rulesFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const exists = fs.existsSync(file);
  const where = finding.file ? ` (${finding.file})` : '';
  const why = reason ? ` Reason: ${reason}` : '';
  const line = `- [dismissed:${finding.id}] Do not report again: "${finding.title}"${where}.${why}\n`;
  fs.appendFileSync(file, (exists ? '' : HEADER) + line);
  return file;
}
