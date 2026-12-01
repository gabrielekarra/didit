import { formatPassThrough, formatSessionStart, formatStop, normalizeInput } from './agents.js';
import { loadConfig } from './config.js';
import { repoRoot } from './git.js';
import { makeT, resolveLanguage } from './i18n.js';
import { parseReceipt } from './receipt.js';
import { collectChange, review } from './review.js';
import { readPrompt } from './scopes.js';
import { loadState, saveState, sessionState, writeLastReview } from './state.js';
import { readTranscript } from './transcript.js';

function serializable(findings) {
  return findings.map(({ id, scope, severity, file, line, title, detail, fix, source }) => ({ id, scope, severity, file, line, title, detail, fix, source }));
}

/** Open the repository and its config for a hook call, or null when didit should stay out. */
function context(agent, rawInput) {
  if (process.env.DIDIT_REVIEWER) return null;
  const input = normalizeInput(agent, rawInput);
  if (input.skip) return null;
  const root = repoRoot(input.cwd);
  if (!root) return null;
  const config = loadConfig(root);
  if (!config.hook || config.hook.enabled === false) return null;
  return { input, root, config };
}

/** Remember what the user asked, for agents whose hooks do not hand over a transcript. */
function recordPrompt(ss, prompt) {
  const text = String(prompt || '').trim();
  if (!text || text.includes('[didit]')) return false;
  ss.prompts = ss.prompts || [];
  if (ss.prompts[ss.prompts.length - 1] === text) return false;
  ss.prompts.push(text.length > 8000 ? text.slice(0, 8000) : text);
  if (ss.prompts.length > 20) ss.prompts = ss.prompts.slice(-20);
  ss.updatedAt = Date.now();
  return true;
}

/**
 * End of the agent's turn: when it ends with the closing block, review the change.
 * Returns the JSON to print for that agent, or null to let it stop silently.
 */
export async function hookStop(rawInput, { agent = 'claude', log = () => {} } = {}) {
  const ctx = context(agent, rawInput);
  if (!ctx) return null;
  const { input, root, config } = ctx;

  const state = loadState(root);
  const ss = sessionState(state, input.sessionId);
  const recorded = input.prompt ? recordPrompt(ss, input.prompt) : false;
  const transcript = readTranscript(agent, input.transcriptPath);
  const requests = input.requests || (transcript.requests.length ? transcript.requests : ss.prompts || []);
  const timeline = input.timeline || transcript.timeline;
  const message = input.message || (agent === 'cursor' ? ss.lastResponse : null) || transcript.lastAssistantText;

  const receipt = parseReceipt(message);
  if (!receipt) {
    if (recorded) saveState(root, state);
    return null;
  }
  const change = collectChange(root, config);
  if (!change.files.length) {
    if (recorded) saveState(root, state);
    return null;
  }

  // A new message from the user starts a new task: the round counter starts again.
  if (requests.length > (ss.requestCount || 0)) ss.rounds = 0;
  ss.requestCount = requests.length;
  if (ss.lastHash === change.hash) {
    saveState(root, state);
    return null; // this exact state was already reviewed
  }

  const fallbackLanguage = ss.language || (state.last && state.last.language) || null;
  const lang = resolveLanguage(config.language, requests.slice(-1)[0] || '', receipt.done.join('\n')) || fallbackLanguage || 'en';
  const t = makeT(lang, (config.labels || {})[lang] || {});
  if (ss.rounds >= config.maxRounds) {
    saveState(root, state);
    return formatStop(agent, { block: false, text: t('maxRounds', { n: config.maxRounds }) });
  }

  log('didit: reviewing…');
  const result = await review(root, config, {
    mode: 'hook',
    change,
    receipt,
    requests,
    timeline,
    previous: ss.findings || [],
    deep: Boolean(config.deep && config.deep.enabled),
    fallbackLanguage,
  });

  ss.rounds += 1;
  ss.lastHash = change.hash;
  ss.findings = serializable(result.findings);
  ss.language = result.language;
  ss.updatedAt = Date.now();
  state.last = { hash: change.hash, findings: ss.findings, language: result.language, agent, at: Date.now() };
  writeLastReview(root, result.text);

  if (result.blocking && ss.rounds < config.maxRounds) {
    saveState(root, state);
    return formatStop(agent, { block: true, text: `[didit] Review of your change:\n\n${result.text}` });
  }
  let text = result.text;
  if (result.blocking) text += `\n\n${t('maxRounds', { n: config.maxRounds })}`;
  else ss.rounds = 0;
  saveState(root, state);
  return formatStop(agent, { block: false, text });
}

/** The user sent a prompt (Codex UserPromptSubmit, Cursor beforeSubmitPrompt, Gemini BeforeAgent). */
export function hookPrompt(rawInput, { agent = 'claude' } = {}) {
  const ctx = context(agent, rawInput);
  if (ctx && ctx.input.prompt) {
    const state = loadState(ctx.root);
    if (recordPrompt(sessionState(state, ctx.input.sessionId), ctx.input.prompt)) saveState(ctx.root, state);
  }
  return formatPassThrough(agent, 'prompt');
}

/** The agent finished writing its answer (Cursor afterAgentResponse): keep it for the stop hook. */
export function hookResponse(rawInput, { agent = 'claude' } = {}) {
  const ctx = context(agent, rawInput);
  if (ctx && ctx.input.message) {
    const state = loadState(ctx.root);
    const ss = sessionState(state, ctx.input.sessionId);
    ss.lastResponse = ctx.input.message.slice(-20000);
    ss.updatedAt = Date.now();
    saveState(ctx.root, state);
  }
  return formatPassThrough(agent, 'response');
}

/** Session start: give the agent the working rules and the closing-block format. */
export function hookSessionStart(rawInput, { agent = 'claude' } = {}) {
  const ctx = context(agent, rawInput);
  if (!ctx) return null;
  return formatSessionStart(agent, readPrompt('agent-rules'));
}
