import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const DELEGATE_TOOLS = new Set(['Task', 'Agent']);

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text')
    .map((b) => b.text)
    .join('\n');
}

function cleanUserText(text) {
  let t = String(text || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(t);
  if (/<command-name>/.test(t)) return args ? args[1].trim() : '';
  if (/^<(local-command|command-|bash-|user-memory|task-notification)/.test(t)) return '';
  if (/^Caveat:/.test(t)) return '';
  if (t.includes('[didit]')) return '';
  if (/^Stop hook feedback/i.test(t)) return '';
  return t;
}

function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'string' ? c : c.text || '')).join('\n');
  return '';
}

/**
 * Read a Claude Code transcript (JSONL). Returns the user's requests, the last assistant text
 * and a timeline of edits and shell commands with their outcome.
 */
export function parseTranscript(file) {
  const out = { requests: [], lastAssistantText: '', timeline: [] };
  if (!file || !fs.existsSync(file)) return out;
  const raw = fs.readFileSync(file, 'utf8');
  const byId = new Map();
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const content = e.message && e.message.content;
    if (e.type === 'user' && !e.isMeta && !e.isSidechain) {
      if (Array.isArray(content)) {
        for (const b of content) {
          if (b && b.type === 'tool_result') {
            const step = byId.get(b.tool_use_id);
            if (step) {
              const text = resultText(b.content);
              const exit = /^Exit code (\d+)/m.exec(text);
              step.ok = !b.is_error && !(exit && exit[1] !== '0');
              step.output = text.slice(-2000);
            }
          }
        }
      }
      const text = cleanUserText(textOf(content));
      if (text) out.requests.push(text);
    }
    if (e.type === 'assistant' && !e.isSidechain && Array.isArray(content)) {
      const text = textOf(content);
      if (text.trim()) out.lastAssistantText = text;
      for (const b of content) {
        if (!b || b.type !== 'tool_use') continue;
        const input = b.input || {};
        let step = null;
        if (EDIT_TOOLS.has(b.name)) {
          step = { kind: 'edit', tool: b.name, file: input.file_path || input.notebook_path || '' };
        } else if (b.name === 'Bash') {
          step = { kind: 'bash', tool: b.name, command: String(input.command || ''), ok: null };
        } else if (DELEGATE_TOOLS.has(b.name)) {
          // A sub-agent may edit files; its edits are not in this transcript, so count it as one.
          step = { kind: 'delegate', tool: b.name };
        }
        if (step) {
          step.index = out.timeline.length;
          out.timeline.push(step);
          if (b.id) byId.set(b.id, step);
        }
      }
    }
  }
  return out;
}

function codexText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((c) => c && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n');
}

/**
 * Best-effort reader for Codex session files (JSONL "rollout" files). The format is not a stable
 * public API, so anything unexpected is skipped; didit also records prompts through hooks.
 */
export function parseCodexTranscript(file) {
  const out = { requests: [], lastAssistantText: '', timeline: [] };
  if (!file || !fs.existsSync(file)) return out;
  const byCall = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const p = e.payload || e.item || e;
    if (!p || typeof p !== 'object') continue;
    if (e.type === 'event_msg' && p.type === 'user_message' && typeof p.message === 'string') {
      const text = cleanUserText(p.message);
      if (text && out.requests[out.requests.length - 1] !== text) out.requests.push(text);
    } else if (p.type === 'message' && p.role === 'user') {
      const text = cleanUserText(codexText(p.content));
      if (text && !/^<(environment_context|user_instructions|permissions)/.test(text) && !text.startsWith('# AGENTS.md') && out.requests[out.requests.length - 1] !== text) {
        out.requests.push(text);
      }
    } else if (p.type === 'message' && p.role === 'assistant') {
      const text = codexText(p.content);
      if (text.trim()) out.lastAssistantText = text;
    } else if (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') {
      let args = {};
      try {
        args = typeof p.arguments === 'string' ? JSON.parse(p.arguments) : p.arguments || p.action || {};
      } catch {
        args = {};
      }
      const raw = Array.isArray(args.command) ? args.command.join(' ') : String(args.cmd || args.command || p.input || '');
      const step = p.name === 'apply_patch' || /\bapply_patch\b/.test(raw) ? { kind: 'edit', tool: 'apply_patch', file: '' } : raw ? { kind: 'bash', tool: p.name || 'shell', command: raw, ok: null } : null;
      if (step) {
        step.index = out.timeline.length;
        out.timeline.push(step);
        if (p.call_id) byCall.set(p.call_id, step);
      }
    } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      const step = byCall.get(p.call_id);
      if (!step || step.kind !== 'bash') continue;
      let output = p.output;
      if (output && typeof output === 'object') output = output.content || JSON.stringify(output);
      output = String(output || '');
      const code = /"exit_code"\s*:\s*(-?\d+)/.exec(output) || /Exit code:?\s*(-?\d+)/i.exec(output);
      step.ok = code ? code[1] === '0' : true;
      step.output = output.slice(-2000);
    }
  }
  return out;
}

/** The session transcript for a given agent, when didit knows how to read it. */
export function readTranscript(agent, file) {
  if (agent === 'claude') return parseTranscript(file);
  if (agent === 'codex') return parseCodexTranscript(file);
  return { requests: [], lastAssistantText: '', timeline: [] };
}

function normCmd(s) {
  return String(s).replace(/\s+/g, ' ').replace(/^\s*(cd\s+\S+\s*&&\s*)+/, '').trim();
}

/**
 * Check a command the agent says it ran: was it run after the last change, and did it pass?
 * Returns 'ok' | 'failed' | 'before_edit' | 'not_run'.
 */
export function checkCommandClaim(timeline, command) {
  const want = normCmd(command);
  if (!want) return 'not_run';
  const lastChange = Math.max(-1, ...timeline.filter((s) => s.kind === 'edit' || s.kind === 'delegate').map((s) => s.index));
  const runs = timeline.filter((s) => s.kind === 'bash' && normCmd(s.command).includes(want));
  if (!runs.length) return 'not_run';
  const last = runs[runs.length - 1];
  if (last.index < lastChange) return 'before_edit';
  if (last.ok === false) return 'failed';
  return 'ok';
}

/** Where Claude Code keeps the transcript of a session started in `cwd`. */
export function findTranscript(sessionId, cwd) {
  if (!sessionId) return null;
  const base = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  const slug = path.resolve(cwd).replace(/[^A-Za-z0-9]/g, '-');
  const direct = path.join(base, slug, `${sessionId}.jsonl`);
  if (fs.existsSync(direct)) return direct;
  try {
    for (const dir of fs.readdirSync(base)) {
      const f = path.join(base, dir, `${sessionId}.jsonl`);
      if (fs.existsSync(f)) return f;
    }
  } catch {
    /* no projects dir */
  }
  return null;
}
