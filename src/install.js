import fs from 'node:fs';
import path from 'node:path';
import { ensureExcluded } from './git.js';
import { PACKAGE_ROOT, readPrompt } from './scopes.js';
import { run, writeJson } from './util.js';

const RULES_START = '<!-- didit:rules:start -->';
const RULES_END = '<!-- didit:rules:end -->';
const OURS = /\bdidit(\.js)?["']?\s+hook\b/;

/**
 * How the agent should call didit. A `didit` on PATH keeps the committed config portable;
 * otherwise the absolute path of this checkout is used (and only works on this machine).
 */
export function diditCommand() {
  if (process.env.DIDIT_COMMAND) {
    const argv = JSON.parse(process.env.DIDIT_COMMAND);
    return { argv, shell: argv.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' '), portable: true };
  }
  const which = run(process.platform === 'win32' ? 'where' : 'which', ['didit'], { allowFail: true });
  if (which.code === 0 && which.stdout.trim()) return { argv: ['didit'], shell: 'didit', portable: true };
  const bin = path.join(PACKAGE_ROOT, 'bin', 'didit.js');
  return { argv: ['node', bin], shell: `node "${bin}"`, portable: false };
}

/** Read a JSON config, refusing to touch one we cannot parse (comments, typos). */
function readConfig(file) {
  if (!fs.existsSync(file)) return { ok: true, data: {} };
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ok: true, data: data && typeof data === 'object' ? data : {} };
  } catch {
    return { ok: false, data: null };
  }
}

function isOurs(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (typeof entry.command === 'string' && OURS.test(entry.command)) return true;
  return Array.isArray(entry.hooks) && entry.hooks.some((h) => h && typeof h.command === 'string' && OURS.test(h.command));
}

/** Put our entry for each event in a `{ hooks: { Event: [...] } }` file, replacing an older didit entry. */
function mergeHooks(file, wanted) {
  const cfg = readConfig(file);
  if (!cfg.ok) return false;
  const data = cfg.data;
  data.hooks = data.hooks && typeof data.hooks === 'object' ? data.hooks : {};
  for (const [event, entry] of Object.entries(wanted)) {
    const list = Array.isArray(data.hooks[event]) ? data.hooks[event] : [];
    data.hooks[event] = [...list.filter((e) => !isOurs(e)), entry];
  }
  return data;
}

/** Add or refresh the didit section of a Markdown instructions file. */
export function upsertRulesSection(file, rules) {
  const section = `${RULES_START}\n## didit\n\n${rules.trim()}\n${RULES_END}\n`;
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  let next;
  const start = current.indexOf(RULES_START);
  const end = current.indexOf(RULES_END);
  if (start !== -1 && end > start) next = current.slice(0, start) + section + current.slice(end + RULES_END.length).replace(/^\n/, '');
  else next = current + (current && !current.endsWith('\n\n') ? (current.endsWith('\n') ? '\n' : '\n\n') : '') + section;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next);
}

function rel(root, file) {
  return path.relative(root, file) || file;
}

/** Write the config a coding agent needs to run didit in this repository. */
export function installAgent(root, agent) {
  ensureExcluded(root);
  const cmd = diditCommand();
  const files = [];
  const notes = [];
  if (!cmd.portable) {
    notes.push(`"didit" is not on PATH, so the config points to ${cmd.argv[1]} — it works only on this machine. Run "npm link" in the didit folder (or install it globally) and run this again before committing.`);
  }
  const hook = (event, extra = '') => `${cmd.shell} hook ${event} --agent ${agent}${extra}`;

  if (agent === 'claude') {
    notes.push('Claude Code uses the didit plugin: /plugin marketplace add gabrielekarra/didit, then /plugin install didit@didit.');
    return { files, notes };
  }

  if (agent === 'codex') {
    const file = path.join(root, '.codex', 'hooks.json');
    const data = mergeHooks(file, {
      SessionStart: { hooks: [{ type: 'command', command: hook('session-start'), timeout: 30 }] },
      UserPromptSubmit: { hooks: [{ type: 'command', command: hook('prompt'), timeout: 30 }] },
      Stop: { hooks: [{ type: 'command', command: hook('stop'), timeout: 1800 }] },
    });
    if (!data) notes.push(`${rel(root, file)} is not valid JSON: add the hooks by hand (see the README).`);
    else {
      writeJson(file, data);
      files.push(rel(root, file));
      notes.push('Codex loads repository hooks only for trusted projects; some versions also need `[features] codex_hooks = true` in ~/.codex/config.toml.');
    }
  }

  if (agent === 'gemini') {
    const file = path.join(root, '.gemini', 'settings.json');
    const data = mergeHooks(file, {
      SessionStart: { hooks: [{ type: 'command', name: 'didit-rules', command: hook('session-start'), timeout: 30000 }] },
      AfterAgent: { hooks: [{ type: 'command', name: 'didit-review', command: hook('stop'), timeout: 1800000, description: 'Review the change when the agent says it is done' }] },
    });
    if (!data) notes.push(`${rel(root, file)} is not plain JSON (comments?): add the hooks by hand (see the README).`);
    else {
      writeJson(file, data);
      files.push(rel(root, file));
      notes.push('Gemini CLI may ask you to confirm project hooks the first time it sees them.');
    }
  }

  if (agent === 'cursor') {
    const file = path.join(root, '.cursor', 'hooks.json');
    const cfg = readConfig(file);
    if (!cfg.ok) notes.push(`${rel(root, file)} is not valid JSON: add the hooks by hand (see the README).`);
    else {
      const data = cfg.data;
      data.version = data.version || 1;
      data.hooks = data.hooks && typeof data.hooks === 'object' ? data.hooks : {};
      const wanted = { beforeSubmitPrompt: hook('prompt'), afterAgentResponse: hook('response'), stop: hook('stop') };
      for (const [event, command] of Object.entries(wanted)) {
        const list = Array.isArray(data.hooks[event]) ? data.hooks[event] : [];
        data.hooks[event] = [...list.filter((e) => !isOurs(e)), { command }];
      }
      writeJson(file, data);
      files.push(rel(root, file));
    }
    const rule = path.join(root, '.cursor', 'rules', 'didit.mdc');
    fs.mkdirSync(path.dirname(rule), { recursive: true });
    fs.writeFileSync(rule, `---\ndescription: didit working rules and closing block\nalwaysApply: true\n---\n\n${readPrompt('agent-rules').trim()}\n`);
    files.push(rel(root, rule));
    notes.push('Cursor can only send findings back to the agent; a review with nothing blocking is saved and shown by "didit last".');
  }

  if (agent === 'opencode') {
    const plugin = path.join(root, '.opencode', 'plugins', 'didit.js');
    const template = fs.readFileSync(path.join(PACKAGE_ROOT, 'integrations', 'opencode', 'didit.js'), 'utf8');
    fs.mkdirSync(path.dirname(plugin), { recursive: true });
    fs.writeFileSync(plugin, template.replace('__DIDIT_COMMAND__', JSON.stringify(cmd.argv)));
    files.push(rel(root, plugin));
    const agentsMd = path.join(root, 'AGENTS.md');
    upsertRulesSection(agentsMd, readPrompt('agent-rules'));
    files.push(rel(root, agentsMd));
  }

  return { files, notes };
}
