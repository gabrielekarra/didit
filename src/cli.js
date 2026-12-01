import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configPath, detectRegressionCommand, detectTestCommand, loadConfig } from './config.js';
import { ensureExcluded, repoRoot } from './git.js';
import { hookSessionStart, hookStop } from './hook.js';
import { makeT, resolveLanguage } from './i18n.js';
import { parseReceipt } from './receipt.js';
import { collectChange, review } from './review.js';
import { addDismissal } from './rules.js';
import { PACKAGE_ROOT, readPrompt } from './scopes.js';
import { loadState, saveState, sessionState, writeLastReview } from './state.js';
import { findTranscript, parseTranscript } from './transcript.js';
import { readJson, readText, writeJson } from './util.js';

const HELP = `didit — did your coding agent do what you asked?

Usage:
  didit init                     set up .didit/config.json in this repository
  didit review [options]         review the current change (base branch → working tree)
  didit check                    automatic checks only, no model (fast, for pre-commit)
  didit dismiss <id> [reason]    never report this finding again (writes .didit/rules.md)
  didit rules                    print the working rules for agents (paste into AGENTS.md)
  didit hook <stop|session-start>  entry point for Claude Code hooks (reads JSON on stdin)

Review options:
  --deep                 also run the regression check and mutation testing (slower)
  --bugfix               treat the change as a bugfix (regression check even without keywords)
  --task "<text>"        what was asked (otherwise read from the Claude Code session)
  --task-file <file>     same, from a file
  --transcript <path|auto>  Claude Code session to read the request and the agent's block from
  --receipt-file <file>  the agent's closing block, from a file
  --base <ref>           compare against this branch or commit (default: auto)
  --scopes a,b           run only these reviewers
  --no-llm               skip the model reviewers
  --no-tests             do not run testCommand
  --json                 print the result as JSON

Exit code: 1 when there are blocking findings, 0 otherwise.`;

function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      opts._.push(a);
      continue;
    }
    const key = a.slice(2);
    if (['deep', 'bugfix', 'no-llm', 'no-tests', 'json', 'help', 'version'].includes(key)) opts[key] = true;
    else opts[key] = argv[++i];
  }
  return opts;
}

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function latestTranscript(cwd) {
  const id = process.env.CLAUDE_CODE_SESSION_ID || process.env.CLAUDE_SESSION_ID;
  const byId = findTranscript(id, cwd);
  if (byId) return byId;
  const base = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  const dir = path.join(base, path.resolve(cwd).replace(/[^A-Za-z0-9]/g, '-'));
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => ({ f: path.join(dir, f), m: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m);
    return files.length ? files[0].f : null;
  } catch {
    return null;
  }
}

function requireRoot() {
  const root = repoRoot(process.cwd());
  if (!root) {
    console.error('didit: not inside a git repository');
    process.exit(2);
  }
  return root;
}

async function cmdReview(opts, { llm = true } = {}) {
  const root = requireRoot();
  const config = loadConfig(root);
  if (opts.base) config.base = opts.base;

  let requests = [];
  let timeline = [];
  let receipt = null;
  const transcriptPath = opts.transcript === 'auto' || opts.transcript === undefined ? latestTranscript(root) : opts.transcript;
  if (transcriptPath && opts.transcript !== 'none') {
    const tr = parseTranscript(transcriptPath);
    requests = tr.requests;
    timeline = tr.timeline;
    receipt = parseReceipt(tr.lastAssistantText);
  }
  if (opts.task) requests = [...requests, opts.task];
  // Free words after "review" (e.g. from /didit:review <text>) are the task too.
  const words = opts._.slice(1).join(' ').trim();
  if (words) requests = [...requests, words];
  if (opts['task-file']) requests = [...requests, readText(opts['task-file'])];
  if (opts['receipt-file']) receipt = parseReceipt(readText(opts['receipt-file']));

  const state = loadState(root);
  const ss = sessionState(state, 'manual');
  const change = collectChange(root, config);
  // Findings of the last manual review count as "previous" only for the same branch, on a newer state.
  const sameWork = ss.mergeBase === change.base.mergeBase && ss.lastHash !== change.hash;
  const result = await review(root, config, {
    mode: 'manual',
    change,
    receipt,
    requests,
    timeline,
    previous: sameWork ? ss.findings || [] : [],
    llm: llm && !opts['no-llm'],
    runTests: !opts['no-tests'],
    deep: Boolean(opts.deep || config.deep.enabled),
    bugfix: opts.bugfix ? true : undefined,
    scopes: opts.scopes ? String(opts.scopes).split(',').map((s) => s.trim()) : undefined,
    fallbackLanguage: ss.language || (state.last && state.last.language) || null,
  });
  if (!result.empty) {
    ss.lastHash = result.hash;
    ss.mergeBase = change.base.mergeBase;
    ss.findings = result.findings.map(({ id, scope, severity, file, line, title, detail, fix, source }) => ({ id, scope, severity, file, line, title, detail, fix, source }));
    ss.language = result.language;
    ss.updatedAt = Date.now();
    state.last = { hash: result.hash, findings: ss.findings, language: result.language, at: Date.now() };
    saveState(root, state);
    writeLastReview(root, result.text);
  }
  if (opts.json) {
    const { t, ...plain } = result;
    console.log(JSON.stringify(plain, null, 2));
  } else {
    console.log(result.text);
  }
  return result.blocking ? 1 : 0;
}

function cmdInit() {
  const root = requireRoot();
  ensureExcluded(root);
  const file = configPath(root);
  const existing = readJson(file, null);
  if (existing) {
    console.log(`didit: ${path.relative(root, file)} already exists.`);
    return 0;
  }
  const testCommand = detectTestCommand(root);
  const regressionCommand = detectRegressionCommand(root, testCommand);
  const config = {
    language: 'auto',
    testCommand,
    scopes: ['request', 'core', 'tests', 'simplicity', 'risk', 'previous'],
    models: { default: 'sonnet', core: 'opus', verify: 'sonnet' },
    maxRounds: 3,
    deep: { enabled: false, regressionCommand, mutationCommand: null, maxMutants: 20 },
  };
  writeJson(file, config);
  console.log(`didit: created ${path.relative(root, file)}`);
  console.log(`  testCommand: ${testCommand || '(none found — set it so didit can run your tests)'}`);
  console.log(`  regressionCommand: ${regressionCommand || '(none — needed only for --deep)'}`);
  console.log('  private state goes in .didit/.state/ (already excluded from git).');
  console.log('\nUsing an agent other than Claude Code? Run: didit rules >> AGENTS.md');
  return 0;
}

function cmdDismiss(opts) {
  const root = requireRoot();
  const [id, ...reason] = opts._.slice(1);
  if (!id) {
    console.error('usage: didit dismiss <id> [reason]');
    return 2;
  }
  const state = loadState(root);
  const pools = [state.last ? state.last.findings : [], ...Object.values(state.sessions || {}).map((s) => s.findings || [])];
  const finding = pools.flat().find((f) => f && f.id === id);
  if (!finding) {
    console.error(`didit: no finding with id ${id} in the last reviews`);
    return 2;
  }
  addDismissal(root, finding, reason.join(' '));
  const config = loadConfig(root);
  const t = makeT(resolveLanguage(config.language, finding.title) || (state.last && state.last.language) || 'en');
  console.log(t('dismissed', { id }));
  return 0;
}

async function cmdHook(opts) {
  const event = opts._[1];
  let input = {};
  try {
    input = JSON.parse(readStdin() || '{}');
  } catch {
    input = {};
  }
  try {
    let out = null;
    if (event === 'stop') out = await hookStop(input, { log: (m) => process.stderr.write(m + '\n') });
    else if (event === 'session-start') out = hookSessionStart(input);
    else {
      console.error(`didit: unknown hook "${event}"`);
      return 0;
    }
    if (out) process.stdout.write(JSON.stringify(out));
  } catch (e) {
    // Never break the user's session because of didit.
    process.stderr.write(`didit: ${e && e.message ? e.message : e}\n`);
  }
  return 0;
}

export async function main(argv) {
  const opts = parseArgs(argv);
  const cmd = opts._[0];
  if (opts.version) {
    console.log(readJson(path.join(PACKAGE_ROOT, 'package.json'), {}).version);
    return 0;
  }
  switch (cmd) {
    case 'review':
      return cmdReview(opts);
    case 'check':
      return cmdReview({ ...opts, 'no-llm': true });
    case 'init':
      return cmdInit();
    case 'dismiss':
      return cmdDismiss(opts);
    case 'rules':
      console.log(readPrompt('agent-rules'));
      return 0;
    case 'hook':
      return cmdHook(opts);
    default:
      console.log(HELP);
      return cmd && cmd !== 'help' ? 2 : 0;
  }
}
