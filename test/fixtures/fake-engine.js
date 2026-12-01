#!/usr/bin/env node
// Stands in for `claude -p` in tests: reads the prompt on stdin and answers like the real CLI
// (`--output-format json` with `structured_output`). FAKE_ENGINE_LOG appends each prompt's scope.
import fs from 'node:fs';

const prompt = fs.readFileSync(0, 'utf8');
const scope = (/Your scope: \*\*(.+?)\*\*/.exec(prompt) || [])[1] || (prompt.includes('prove each one wrong') ? 'verify' : 'unknown');
if (process.env.FAKE_ENGINE_LOG) fs.appendFileSync(process.env.FAKE_ENGINE_LOG, `${scope}|${process.env.DIDIT_REVIEWER || ''}\n`);

let out = { findings: [] };
if (scope.startsWith('did the change')) {
  out = {
    findings: [],
    claims: [
      { kind: 'done', index: 0, status: 'verified' },
      { kind: 'done', index: 1, status: 'not_done', note: 'the form is not changed' },
    ],
  };
} else if (scope.startsWith('bugs')) {
  out = {
    findings: [
      { severity: 'evaluate', file: 'src/limit.js', line: 3, title: 'The extra check is never reached', fix: 'Remove it.' },
      { severity: 'minor', file: 'src/limit.js', line: 1, title: 'Speculative remark', fix: 'n/a' },
    ],
  };
} else if (scope === 'verify') {
  const ids = [...prompt.matchAll(/^- \[([0-9a-f]{5})\]/gm)].map((m) => m[1]);
  const speculative = [...prompt.matchAll(/^- \[([0-9a-f]{5})\][^\n]*Speculative remark/gm)].map((m) => m[1]);
  out = { verdicts: ids.map((id) => ({ id, keep: !speculative.includes(id), reason: 'checked' })) };
} else if (scope.startsWith('findings from the previous')) {
  const ids = [...prompt.matchAll(/^- \[([0-9a-f]{5})\]/gm)].map((m) => m[1]);
  out = { findings: [], previous: ids.map((id) => ({ id, status: 'resolved' })) };
}

process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: out, total_cost_usd: 0.01 }));
