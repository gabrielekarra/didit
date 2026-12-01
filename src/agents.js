/**
 * Adapters for the coding agents didit plugs into. Each agent has its own hook format; inside
 * didit everything is normalised to { sessionId, cwd, message, prompt, transcriptPath, ... }
 * and the result goes back in the shape that agent understands.
 */

export const AGENTS = ['claude', 'codex', 'gemini', 'cursor', 'opencode'];

function firstRoot(input) {
  const roots = input.workspace_roots || input.workspaceRoots;
  return Array.isArray(roots) && roots.length ? roots[0] : null;
}

/** Normalise the JSON an agent's hook receives. */
export function normalizeInput(agent, input = {}) {
  const base = {
    agent,
    sessionId: input.session_id || input.sessionId || input.conversation_id || null,
    cwd:
      input.cwd ||
      firstRoot(input) ||
      process.env.CLAUDE_PROJECT_DIR ||
      process.env.GEMINI_PROJECT_DIR ||
      process.env.CURSOR_PROJECT_DIR ||
      process.cwd(),
    transcriptPath: input.transcript_path || null,
    message: null,
    prompt: null,
    requests: null,
    timeline: null,
    skip: false,
  };
  switch (agent) {
    case 'gemini':
      // AfterAgent: the turn's prompt and the agent's final text come in the input.
      return { ...base, message: input.prompt_response || null, prompt: input.prompt || null, transcriptPath: null };
    case 'cursor':
      // stop: only a status; the text comes from afterAgentResponse, the prompt from beforeSubmitPrompt.
      return {
        ...base,
        message: input.text || null,
        prompt: input.prompt || null,
        skip: input.hook_event_name === 'stop' && input.status && input.status !== 'completed',
      };
    case 'opencode':
      // Built by didit's opencode plugin from the session's messages.
      return {
        ...base,
        message: input.last_assistant_message || null,
        requests: Array.isArray(input.requests) ? input.requests : null,
        timeline: Array.isArray(input.timeline) ? input.timeline : null,
      };
    case 'codex':
    case 'claude':
    default:
      return { ...base, message: input.last_assistant_message || null, prompt: input.prompt || null };
  }
}

/**
 * Shape the Stop result for the agent. `block` sends `text` back to the agent so it fixes the
 * findings; otherwise `text` is shown to the person when the agent has a way to show it.
 */
export function formatStop(agent, { block, text }) {
  if (!text) return null;
  switch (agent) {
    case 'gemini':
      return block ? { decision: 'deny', reason: text, systemMessage: 'didit: findings sent back to the agent' } : { systemMessage: `didit\n\n${text}` };
    case 'cursor':
      // Cursor's stop hook can only queue a follow-up message for the agent.
      return block ? { followup_message: text } : {};
    case 'opencode':
      return block ? { followup: text } : { message: `[didit]\n\n${text}` };
    case 'codex':
    case 'claude':
    default:
      return block ? { decision: 'block', reason: text } : { systemMessage: `didit\n\n${text}` };
  }
}

export function formatSessionStart(agent, context) {
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } };
}

/** What a prompt/response recording hook prints, so the agent carries on normally. */
export function formatPassThrough(agent, event) {
  if (agent === 'cursor' && event === 'prompt') return { continue: true };
  if (agent === 'cursor') return {};
  return null;
}
