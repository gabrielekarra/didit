// didit for opencode — written by `didit install opencode`.
// When a session goes idle after the agent's closing block, didit reviews the change and, if
// something blocks, sends the findings back to the agent. Reviews never break the session.
import { spawn } from 'node:child_process';

const DIDIT = __DIDIT_COMMAND__;
const EDIT_TOOLS = new Set(['edit', 'write', 'patch', 'multiedit']);

function textOf(parts) {
  return (parts || [])
    .filter((p) => p && p.type === 'text' && !p.synthetic && !p.ignored && typeof p.text === 'string')
    .map((p) => p.text)
    .join('\n')
    .trim();
}

function runDidit(input, cwd) {
  return new Promise((resolve) => {
    const child = spawn(DIDIT[0], [...DIDIT.slice(1), 'hook', 'stop', '--agent', 'opencode'], { cwd, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => resolve(null));
    child.on('close', () => {
      try {
        resolve(out.trim() ? JSON.parse(out) : null);
      } catch {
        resolve(null);
      }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

/** The user's requests, the agent's last answer and its edits and commands, from the session. */
export function readSession(messages) {
  const requests = [];
  const timeline = [];
  let last = '';
  for (const m of messages || []) {
    const role = m && m.info && m.info.role;
    if (role === 'user') {
      const text = textOf(m.parts);
      if (text && !text.includes('[didit]')) requests.push(text);
    } else if (role === 'assistant') {
      const text = textOf(m.parts);
      if (text) last = text;
      for (const p of m.parts || []) {
        if (!p || p.type !== 'tool' || !p.state) continue;
        const input = p.state.input || {};
        if (EDIT_TOOLS.has(p.tool)) timeline.push({ kind: 'edit', tool: p.tool, file: String(input.filePath || '') });
        else if (p.tool === 'bash') {
          const exit = p.state.metadata && p.state.metadata.exit;
          timeline.push({ kind: 'bash', tool: 'bash', command: String(input.command || ''), ok: p.state.status === 'completed' && (exit === undefined || exit === null || exit === 0) });
        } else if (p.tool === 'task') timeline.push({ kind: 'delegate', tool: 'task' });
      }
    }
  }
  timeline.forEach((s, i) => (s.index = i));
  return { requests, timeline, last };
}

export const DiditPlugin = async ({ client, directory, worktree }) => {
  if (process.env.DIDIT_REVIEWER) return {};
  const running = new Set();
  return {
    event: async ({ event }) => {
      if (!event || event.type !== 'session.idle') return;
      const sessionID = event.properties && event.properties.sessionID;
      if (!sessionID || running.has(sessionID)) return;
      running.add(sessionID);
      try {
        const res = await client.session.messages({ path: { id: sessionID } });
        const { requests, timeline, last } = readSession((res && res.data) || []);
        const cwd = worktree || directory;
        const out = await runDidit({ session_id: sessionID, cwd, last_assistant_message: last, requests, timeline }, cwd);
        if (!out) return;
        if (out.followup) {
          const body = { parts: [{ type: 'text', text: out.followup }] };
          if (client.session.promptAsync) await client.session.promptAsync({ path: { id: sessionID }, body });
          else await client.session.prompt({ path: { id: sessionID }, body });
        } else if (out.message) {
          await client.session.prompt({ path: { id: sessionID }, body: { noReply: true, parts: [{ type: 'text', text: out.message }] } });
        }
      } catch {
        /* never break the session because of didit */
      } finally {
        running.delete(sessionID);
      }
    },
  };
};
