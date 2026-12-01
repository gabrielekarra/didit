import { allLabels } from './i18n.js';

/*
 * The closing block the agent writes when it says it is done:
 *
 *   ✅ I did:
 *   - Added the login limit (auth/rateLimit.js)
 *   🧪 I tested:
 *   - `npm test` → 214 passed
 *   - Not tested: counter reset after a minute
 *   ➡️ Next step:
 *   - Try a wrong password 6 times
 *
 * Sections are recognised by the emoji, by a hidden marker (<!-- didit:done -->), or by the
 * label in any supported language, so parsing never depends on the language the agent writes in.
 */

const SECTION_EMOJI = { done: ['✅'], tested: ['🧪'], next: ['➡️', '➡', '👉'] };
const EXTRA_LABELS = {
  done: ['what i did', 'i changed'],
  tested: ['what i tested', 'i ran'],
  next: ['next steps', 'what next', 'prossimi passi', 'siguientes pasos', 'prochaines étapes', 'nächste schritte', 'próximos passos'],
};

function norm(s) {
  return s
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

const LABELS = Object.fromEntries(
  ['done', 'tested', 'next'].map((k) => [k, [...allLabels(k), ...EXTRA_LABELS[k]].map(norm)]),
);
const NOT_TESTED = [...allLabels('notTested'), 'untested', 'not run', 'non eseguito'].map(norm);

/** If `line` opens a section, return { key, rest } (rest = text after the colon on the same line). */
export function matchHeading(line) {
  const marker = /<!--\s*didit:(done|tested|next)\s*-->/i.exec(line);
  if (marker) return { key: marker[1].toLowerCase(), rest: line.replace(marker[0], '').trim() };
  let s = line.trim();
  if (!s) return null;
  s = s.replace(/^#{1,6}\s*/, '').replace(/^>\s*/, '');
  let emojiKey = null;
  for (const [key, list] of Object.entries(SECTION_EMOJI)) {
    for (const e of list) {
      if (s.startsWith(e)) {
        emojiKey = key;
        s = s.slice(e.length).replace(/^️/, '').trim();
      }
    }
  }
  const stripped = s.replace(/^\*\*|^__/, '').trim();
  const m = /^([^:：*_]{1,40}?)\s*(\*\*|__)?\s*[:：]\s*(\*\*|__)?\s*(.*)$/.exec(stripped);
  const labelText = m ? norm(m[1]) : norm(stripped.replace(/(\*\*|__)\s*$/, ''));
  const rest = m ? m[4].trim() : '';
  for (const key of ['done', 'tested', 'next']) {
    if (LABELS[key].includes(labelText)) return { key, rest };
  }
  // An emoji heading with an unknown label still counts (any language).
  if (emojiKey && (m || stripped.length < 40)) return { key: emojiKey, rest };
  return null;
}

function bullet(line) {
  const m = /^\s*(?:[-*•+]|\d+[.)])\s+(.*)$/.exec(line);
  return m ? m[1].trim() : null;
}

/** Parse the closing block. Returns null when the message does not contain one. */
export function parseReceipt(message) {
  if (!message) return null;
  const lines = String(message).split(/\r?\n/);
  const sections = { done: [], tested: [], next: [] };
  let found = false;
  let current = null;
  for (const line of lines) {
    const h = matchHeading(line);
    if (h) {
      current = h.key;
      found = found || h.key === 'done';
      if (h.rest) sections[current].push(h.rest);
      continue;
    }
    if (!current) continue;
    const b = bullet(line);
    if (b !== null) {
      sections[current].push(b);
    } else if (line.trim() === '') {
      continue;
    } else if (/^\s{2,}\S/.test(line) && sections[current].length) {
      sections[current][sections[current].length - 1] += ' ' + line.trim();
    } else {
      // Plain prose after the block ends the current section.
      current = null;
    }
  }
  if (!found || sections.done.length === 0) return null;
  const tested = [];
  const untested = [];
  for (const item of sections.tested) {
    const nt = isNotTested(item);
    if (nt !== null) untested.push(nt);
    else tested.push(item);
  }
  return {
    done: sections.done.map(cleanItem),
    tested: tested.map(cleanItem),
    untested: untested.map(cleanItem),
    next: sections.next.map(cleanItem),
  };
}

function cleanItem(s) {
  return s.replace(/\*\*/g, '').trim();
}

function isNotTested(item) {
  const m = /^\**([^:：]{2,30}?)\**\s*[:：]\s*(.*)$/.exec(item.trim());
  if (m && NOT_TESTED.includes(norm(m[1]))) return m[2];
  return null;
}

const RUNNERS = /^(npm|npx|pnpm|yarn|bun|bunx|node|deno|pytest|python3?|uv|poetry|tox|mvn|mvnw|\.\/mvnw|gradle|\.\/gradlew|gradlew|go|cargo|make|dotnet|vitest|jest|mocha|ava|phpunit|composer|bundle|rspec|rake|mix|swift|ctest|tsc|eslint|ruff|mypy|playwright|cypress|php|sbt|lein|flutter|dart)\b/;

/** Extract the command from a "tested" item, if it names one. */
export function extractCommand(item) {
  const ticks = /`([^`]+)`/.exec(item);
  if (ticks && RUNNERS.test(ticks[1].trim())) return ticks[1].trim();
  const head = item.split(/\s*(?:→|->|=>|—|–|:\s|\(|\s-\s)/)[0].trim();
  if (RUNNERS.test(head)) return head;
  return null;
}

const FILE_RE = /^[\w@~.\/-]*[\w-]\.[A-Za-z][A-Za-z0-9]{0,6}$/;

/** File names a "done" item says it touched, e.g. "Added X (auth/rateLimit.js)". */
export function extractFiles(item) {
  const out = new Set();
  const candidates = [];
  for (const m of item.matchAll(/`([^`]+)`/g)) candidates.push(m[1]);
  for (const m of item.matchAll(/\(([^)]+)\)/g)) candidates.push(...m[1].split(/[,;\s]+/));
  for (const tok of item.split(/\s+/)) if (tok.includes('/')) candidates.push(tok.replace(/[),.;:]+$/, ''));
  for (let c of candidates) {
    c = c.trim().replace(/^[(\[]+|[)\],.;:]+$/g, '');
    if (!c || /^https?:/i.test(c) || /^\d+(\.\d+)+$/.test(c)) continue;
    if (/:\d+$/.test(c)) c = c.replace(/:\d+$/, '');
    if (FILE_RE.test(c) && !/^(e\.g|i\.e|etc)\b/i.test(c)) out.add(c.replace(/^\.\//, ''));
  }
  return [...out];
}
