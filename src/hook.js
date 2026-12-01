import { loadConfig } from './config.js';
import { repoRoot } from './git.js';
import { makeT, resolveLanguage } from './i18n.js';
import { parseReceipt } from './receipt.js';
import { collectChange, review } from './review.js';
import { readPrompt } from './scopes.js';
import { loadState, saveState, sessionState, writeLastReview } from './state.js';
import { parseTranscript } from './transcript.js';

function serializable(findings) {
  return findings.map(({ id, scope, severity, file, line, title, detail, fix, source }) => ({ id, scope, severity, file, line, title, detail, fix, source }));
}

/**
 * Stop hook: when the agent ends its turn with the closing block, review the change.
 * Returns the JSON to print, or null to let the agent stop silently.
 */
export async function hookStop(input, { log = () => {} } = {}) {
  if (process.env.DIDIT_REVIEWER) return null;
  const cwd = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const root = repoRoot(cwd);
  if (!root) return null;
  const config = loadConfig(root);
  if (!config.hook || config.hook.enabled === false) return null;

  const transcript = parseTranscript(input.transcript_path);
  const message = input.last_assistant_message || transcript.lastAssistantText;
  const receipt = parseReceipt(message);
  if (!receipt) return null;

  const change = collectChange(root, config);
  if (!change.files.length) return null;

  const state = loadState(root);
  const ss = sessionState(state, input.session_id);
  // A new message from the user starts a new task: the round counter starts again.
  if (transcript.requests.length > (ss.requestCount || 0)) ss.rounds = 0;
  ss.requestCount = transcript.requests.length;
  if (ss.lastHash === change.hash) return null; // this exact state was already reviewed

  const fallbackLanguage = ss.language || (state.last && state.last.language) || null;
  const lang = resolveLanguage(config.language, transcript.requests.slice(-1)[0] || '', receipt.done.join('\n')) || fallbackLanguage || 'en';
  const t = makeT(lang, (config.labels || {})[lang] || {});
  if (ss.rounds >= config.maxRounds) {
    saveState(root, state);
    return { systemMessage: `didit: ${t('maxRounds', { n: config.maxRounds })}` };
  }

  log('didit: reviewing…');
  const result = await review(root, config, {
    mode: 'hook',
    change,
    receipt,
    requests: transcript.requests,
    timeline: transcript.timeline,
    previous: ss.findings || [],
    deep: Boolean(config.deep && config.deep.enabled),
    fallbackLanguage,
  });

  ss.rounds += 1;
  ss.lastHash = change.hash;
  ss.findings = serializable(result.findings);
  ss.language = result.language;
  ss.updatedAt = Date.now();
  state.last = { hash: change.hash, findings: ss.findings, language: result.language, at: Date.now() };
  saveState(root, state);
  writeLastReview(root, result.text);

  if (result.blocking && ss.rounds < config.maxRounds) {
    return { decision: 'block', reason: `[didit] Review of your change:\n\n${result.text}` };
  }
  let text = result.text;
  if (result.blocking) text += `\n\n${t('maxRounds', { n: config.maxRounds })}`;
  else ss.rounds = 0;
  saveState(root, state);
  return { systemMessage: `didit\n\n${text}` };
}

/** SessionStart hook: give the agent the working rules and the closing-block format. */
export function hookSessionStart(input) {
  if (process.env.DIDIT_REVIEWER) return null;
  const cwd = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const root = repoRoot(cwd);
  if (!root) return null;
  const config = loadConfig(root);
  if (!config.hook || config.hook.enabled === false) return null;
  return {
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: readPrompt('agent-rules'),
    },
  };
}
