import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { formatStop, normalizeInput } from '../src/agents.js';
import { upsertRulesSection } from '../src/install.js';
import { parseCodexTranscript } from '../src/transcript.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'didit.js');
const FAKE = path.join(ROOT, 'test', 'fixtures', 'fake-engine.js');
const DIDIT_COMMAND = JSON.stringify(['node', BIN]);

function sh(cwd, cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', ...opts, env: { ...process.env, DIDIT_REVIEWER: '', DIDIT_COMMAND, ...(opts.env || {}) } });
  if (r.error) throw r.error;
  return r;
}

function write(dir, rel, content) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), content);
}

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'didit-agents-'));
  sh(dir, 'git', ['init', '-q', '-b', 'main']);
  sh(dir, 'git', ['config', 'user.email', 't@t']);
  sh(dir, 'git', ['config', 'user.name', 't']);
  write(dir, 'src/limit.js', 'export function allowed(n) {\n  return n < 5;\n}\n');
  sh(dir, 'git', ['add', '-A']);
  sh(dir, 'git', ['commit', '-qm', 'base']);
  sh(dir, 'git', ['checkout', '-qb', 'feature']);
  write(dir, '.didit/config.json', JSON.stringify({ engine: { type: 'command', command: ['node', FAKE] } }));
  write(dir, 'src/limit.js', 'export function allowed(n, max = 5) {\n  return n < max;\n}\n');
  return dir;
}

const BLOCK = '✅ Ho fatto:\n- Aggiunto il limite (src/limit.js)\n- Mostrato il messaggio nel form (LoginForm.vue)\n🧪 Ho testato:\n- Non testato: tutto\n➡️ Prossimo passo:\n- Prova a mano';
const PROMPT = 'Aggiungi un limite di 5 tentativi e mostra il messaggio nel form';

function hook(dir, agent, event, input) {
  const r = sh(dir, 'node', [BIN, 'hook', event, '--agent', agent], { input: JSON.stringify(input) });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

test('normalizeInput and formatStop speak each agent\'s format', () => {
  assert.equal(normalizeInput('gemini', { prompt: 'p', prompt_response: 'r', session_id: 's' }).message, 'r');
  assert.equal(normalizeInput('cursor', { conversation_id: 'c', workspace_roots: ['/w'] }).cwd, '/w');
  assert.equal(normalizeInput('cursor', { hook_event_name: 'stop', status: 'aborted' }).skip, true);
  assert.equal(normalizeInput('cursor', { hook_event_name: 'stop', status: 'completed' }).skip, false);
  assert.deepEqual(formatStop('claude', { block: true, text: 'x' }), { decision: 'block', reason: 'x' });
  assert.deepEqual(formatStop('codex', { block: true, text: 'x' }), { decision: 'block', reason: 'x' });
  assert.equal(formatStop('gemini', { block: true, text: 'x' }).decision, 'deny');
  assert.deepEqual(formatStop('cursor', { block: true, text: 'x' }), { followup_message: 'x' });
  assert.deepEqual(formatStop('cursor', { block: false, text: 'x' }), {});
  assert.deepEqual(formatStop('opencode', { block: true, text: 'x' }), { followup: 'x' });
  assert.match(formatStop('opencode', { block: false, text: 'x' }).message, /^\[didit\]/);
});

test('Gemini CLI: AfterAgent records the prompt, denies with the findings, ignores its own retry prompt', () => {
  const dir = makeRepo();
  const out = hook(dir, 'gemini', 'stop', { session_id: 'g1', cwd: dir, hook_event_name: 'AfterAgent', prompt: PROMPT, prompt_response: BLOCK });
  assert.equal(out.decision, 'deny');
  assert.match(out.reason, /❌ "Mostrato il messaggio nel form \(LoginForm\.vue\)"/);
  assert.match(out.reason, /Ho controllato: richiesta/);
  // The retry turn's prompt is didit's own feedback: not recorded as a user request.
  write(dir, 'src/limit.js', 'export function allowed(n, max = 5) {\n  return n < max && n >= 0;\n}\n');
  hook(dir, 'gemini', 'stop', { session_id: 'g1', cwd: dir, prompt: out.reason, prompt_response: 'no block here' });
  const state = JSON.parse(fs.readFileSync(path.join(dir, '.didit/.state/state.json'), 'utf8'));
  assert.deepEqual(state.sessions.g1.prompts, [PROMPT]);
  const ss = hook(dir, 'gemini', 'session-start', { cwd: dir, source: 'startup' });
  assert.match(ss.hookSpecificOutput.additionalContext, /✅ I did:/);
});

test('Codex: Stop blocks Claude-style, prompts come from UserPromptSubmit when the transcript is unreadable', () => {
  const dir = makeRepo();
  assert.equal(hook(dir, 'codex', 'prompt', { session_id: 'x1', cwd: dir, hook_event_name: 'UserPromptSubmit', prompt: PROMPT }), null);
  const out = hook(dir, 'codex', 'stop', { session_id: 'x1', cwd: dir, hook_event_name: 'Stop', transcript_path: '/nonexistent', last_assistant_message: BLOCK, stop_hook_active: false });
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /^\[didit\]/);
  assert.match(out.reason, /Ho controllato: richiesta/);
});

test('Codex transcript: requests, last answer and commands with their exit codes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'didit-codex-'));
  const file = path.join(dir, 'rollout.jsonl');
  const lines = [
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>cwd</environment_context>' }] } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'Fix the login bug' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix the login bug' }] } },
    { type: 'response_item', payload: { type: 'function_call', name: 'shell', call_id: 'c1', arguments: JSON.stringify({ command: ['npm', 'test'] }) } },
    { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: JSON.stringify({ output: 'fail', metadata: { exit_code: 1 } }) } },
    { type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'c2', input: '*** Begin Patch' } },
    { type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'c3', arguments: JSON.stringify({ cmd: 'npm run lint' }) } },
    { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c3', output: 'Process exited with code 0\nExit code: 0' } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '✅ I did:\n- x' }] } },
  ];
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n'));
  const tr = parseCodexTranscript(file);
  assert.deepEqual(tr.requests, ['Fix the login bug']);
  assert.equal(tr.lastAssistantText, '✅ I did:\n- x');
  assert.deepEqual(tr.timeline.map((s) => [s.kind, s.command || s.tool, s.ok]), [
    ['bash', 'npm test', false],
    ['edit', 'apply_patch', undefined],
    ['bash', 'npm run lint', true],
  ]);
});

test('Cursor: prompt and response are recorded, stop sends a follow-up, an aborted turn is ignored', () => {
  const dir = makeRepo();
  const common = { conversation_id: 'cur1', workspace_roots: [dir] };
  assert.deepEqual(hook(dir, 'cursor', 'prompt', { ...common, hook_event_name: 'beforeSubmitPrompt', prompt: PROMPT }), { continue: true });
  assert.deepEqual(hook(dir, 'cursor', 'response', { ...common, hook_event_name: 'afterAgentResponse', text: BLOCK }), {});
  assert.equal(hook(dir, 'cursor', 'stop', { ...common, hook_event_name: 'stop', status: 'aborted', loop_count: 0 }), null);
  const out = hook(dir, 'cursor', 'stop', { ...common, hook_event_name: 'stop', status: 'completed', loop_count: 0 });
  assert.match(out.followup_message, /^\[didit\] Review of your change/);
  assert.match(out.followup_message, /❌ "Mostrato il messaggio nel form/);
  assert.match(sh(dir, 'node', [BIN, 'last']).stdout, /Ho trovato:/);
  // A broken input never blocks the user's prompt.
  const bad = sh(dir, 'node', [BIN, 'hook', 'prompt', '--agent', 'cursor'], { input: 'not json' });
  assert.equal(bad.stdout, '{"continue":true}');
});

test('opencode: the installed plugin reads the session and sends the findings back', async () => {
  const dir = makeRepo();
  const r = sh(dir, 'node', [BIN, 'install', 'opencode']);
  assert.equal(r.status, 0, r.stderr);
  const pluginFile = path.join(dir, '.opencode/plugins/didit.js');
  assert.match(fs.readFileSync(pluginFile, 'utf8'), new RegExp(`const DIDIT = \\["node","${BIN.replace(/[/.]/g, '\\$&')}"\\];`));
  assert.match(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), /<!-- didit:rules:start -->[\s\S]*✅ I did:[\s\S]*<!-- didit:rules:end -->/);

  const mod = await import(pathToFileURL(pluginFile).href);
  const messages = [
    { info: { role: 'user' }, parts: [{ type: 'text', text: PROMPT }] },
    {
      info: { role: 'assistant' },
      parts: [
        { type: 'tool', tool: 'edit', state: { status: 'completed', input: { filePath: `${dir}/src/limit.js` } } },
        { type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'npm test' }, metadata: { exit: 1 } } },
        { type: 'text', text: BLOCK },
      ],
    },
  ];
  const session = mod.readSession(messages);
  assert.deepEqual(session.requests, [PROMPT]);
  assert.deepEqual(session.timeline.map((s) => [s.kind, s.ok]), [['edit', undefined], ['bash', false]]);

  const sent = [];
  const client = {
    session: {
      messages: async () => ({ data: messages }),
      promptAsync: async (req) => sent.push(['async', req]),
      prompt: async (req) => sent.push(['prompt', req]),
    },
  };
  const hooks = await mod.DiditPlugin({ client, directory: dir, worktree: dir });
  await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'oc1' } } });
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 'async');
  assert.equal(sent[0][1].path.id, 'oc1');
  assert.match(sent[0][1].body.parts[0].text, /❌ "Mostrato il messaggio nel form/);
  // Same state again: nothing new to say.
  await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'oc1' } } });
  assert.equal(sent.length, 1);
});

test('install: merges with existing hooks, is idempotent, and refuses files it cannot parse', () => {
  const dir = makeRepo();
  write(dir, '.codex/hooks.json', JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'my-own-check' }] }] } }));
  write(dir, '.gemini/settings.json', '{ // comments\n "theme": "x" }');
  assert.equal(sh(dir, 'node', [BIN, 'install', 'codex', 'gemini', 'cursor']).status, 0);
  assert.equal(sh(dir, 'node', [BIN, 'install', 'codex', 'cursor']).status, 0);
  const codex = JSON.parse(fs.readFileSync(path.join(dir, '.codex/hooks.json'), 'utf8'));
  assert.equal(codex.hooks.Stop.length, 2, 'own hook kept, didit added once');
  assert.equal(codex.hooks.Stop[0].hooks[0].command, 'my-own-check');
  assert.match(codex.hooks.Stop[1].hooks[0].command, /didit\.js"? hook stop --agent codex$/);
  assert.equal(codex.hooks.UserPromptSubmit.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, '.gemini/settings.json'), 'utf8'), '{ // comments\n "theme": "x" }');
  const cursor = JSON.parse(fs.readFileSync(path.join(dir, '.cursor/hooks.json'), 'utf8'));
  assert.equal(cursor.version, 1);
  assert.deepEqual(Object.keys(cursor.hooks).sort(), ['afterAgentResponse', 'beforeSubmitPrompt', 'stop']);
  assert.equal(cursor.hooks.stop.length, 1);
  assert.match(fs.readFileSync(path.join(dir, '.cursor/rules/didit.mdc'), 'utf8'), /^---\ndescription: .*\nalwaysApply: true\n---/);
  fs.rmSync(path.join(dir, '.gemini'), { recursive: true });
  assert.equal(sh(dir, 'node', [BIN, 'install', 'gemini']).status, 0);
  const gemini = JSON.parse(fs.readFileSync(path.join(dir, '.gemini/settings.json'), 'utf8'));
  assert.equal(gemini.hooks.AfterAgent[0].hooks[0].timeout, 1800000);
  assert.equal(sh(dir, 'node', [BIN, 'install', 'nope']).status, 2);
});

test('upsertRulesSection replaces its own section and keeps the rest', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'didit-md-'));
  const file = path.join(dir, 'AGENTS.md');
  fs.writeFileSync(file, '# Project\n\nUse pnpm.\n');
  upsertRulesSection(file, 'rule v1');
  upsertRulesSection(file, 'rule v2');
  const text = fs.readFileSync(file, 'utf8');
  assert.equal((text.match(/didit:rules:start/g) || []).length, 1);
  assert.match(text, /^# Project\n\nUse pnpm\.\n\n<!-- didit:rules:start -->\n## didit\n\nrule v2\n<!-- didit:rules:end -->\n$/);
});
