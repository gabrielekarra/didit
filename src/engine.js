import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runAsync, truncate } from './util.js';

export const FINDINGS_SCHEMA = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['blocker', 'evaluate', 'minor'] },
          file: { type: 'string' },
          line: { type: 'integer' },
          title: { type: 'string' },
          detail: { type: 'string' },
          fix: { type: 'string' },
          evidence: { type: 'string' },
        },
        required: ['severity', 'title'],
      },
    },
    claims: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['done', 'tested'] },
          index: { type: 'integer' },
          status: { type: 'string', enum: ['verified', 'partial', 'not_done', 'unclear'] },
          note: { type: 'string' },
        },
        required: ['kind', 'index', 'status'],
      },
    },
    previous: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          status: { type: 'string', enum: ['resolved', 'open'] },
          note: { type: 'string' },
        },
        required: ['id', 'status'],
      },
    },
  },
  required: ['findings'],
};

export const VERIFY_SCHEMA = {
  type: 'object',
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          keep: { type: 'boolean' },
          severity: { type: 'string', enum: ['blocker', 'evaluate', 'minor'] },
          reason: { type: 'string' },
        },
        required: ['id', 'keep'],
      },
    },
  },
  required: ['verdicts'],
};

/** Pull a JSON object out of model output: a fenced block, or the outermost braces. */
export function extractJson(text) {
  const s = String(text || '');
  const fences = [...s.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)];
  for (let i = fences.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(fences[i][1]);
    } catch {
      /* try the next one */
    }
  }
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first !== -1 && last > first) {
    try {
      return JSON.parse(s.slice(first, last + 1));
    } catch {
      /* not JSON */
    }
  }
  return null;
}

/** Interpret the stdout of a reviewer process. Understands `claude -p --output-format json`. */
export function parseEngineOutput(stdout) {
  let outer = null;
  try {
    outer = JSON.parse(stdout);
  } catch {
    outer = null;
  }
  if (outer && outer.type === 'result') {
    if (outer.is_error) return { ok: false, error: truncate(outer.result || outer.subtype || 'error', 300), cost: outer.total_cost_usd || 0 };
    const data = outer.structured_output && typeof outer.structured_output === 'object' ? outer.structured_output : extractJson(outer.result);
    if (!data) return { ok: false, error: 'no JSON in the answer', cost: outer.total_cost_usd || 0 };
    return { ok: true, data, cost: outer.total_cost_usd || 0 };
  }
  if (outer && typeof outer === 'object') return { ok: true, data: outer, cost: Number(outer.cost_usd || 0) };
  const data = extractJson(stdout);
  return data ? { ok: true, data, cost: 0 } : { ok: false, error: truncate(String(stdout || '').trim() || 'empty answer', 300), cost: 0 };
}

/**
 * Ready-made reviewer commands for other coding agents, all read-only, prompt on stdin.
 * `engine.model` picks the model for every reviewer (the `models` map uses Claude names).
 */
export const PRESETS = {
  codex: {
    command: ['codex', 'exec', '--sandbox', 'read-only', '--ephemeral', '--skip-git-repo-check', '--color', 'never', '{modelArgs}', '-o', '{outputFile}', '-'],
    modelFlag: '-m',
  },
  gemini: {
    // "plan" is Gemini CLI's read-only approval mode; -p is appended to the prompt read from stdin.
    command: ['gemini', '--approval-mode', 'plan', '{modelArgs}', '-p', 'Follow the instructions above and answer with the JSON only.'],
    modelFlag: '-m',
  },
};

let restrictedUnsupported = false;

function claudeArgs(config, model, schema, { restricted }) {
  const args = [
    '-p',
    '--output-format', 'json',
    '--json-schema', JSON.stringify(schema),
    '--tools', 'Read,Grep,Glob',
    '--allowedTools', 'Read,Grep,Glob',
    '--disallowedTools', 'Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch',
    '--no-session-persistence',
    '--strict-mcp-config',
  ];
  if (model) args.push('--model', model);
  if (restricted) args.push('--restricted');
  args.push(...(config.engine.extraArgs || []));
  return args;
}

/**
 * Run one reviewer as a separate process with a clean context and read-only tools.
 * DIDIT_REVIEWER=1 stops didit's own hooks from firing inside the reviewer.
 */
export async function runReviewer({ root, config, prompt, schema, model }) {
  const env = { DIDIT_REVIEWER: '1' };
  const timeoutMs = (config.timeouts.reviewerSeconds || 900) * 1000;
  const engine = config.engine || {};
  const preset = PRESETS[engine.type];
  const commandTemplate = preset ? preset.command : engine.type === 'command' && Array.isArray(engine.command) && engine.command.length ? engine.command : null;
  const modelFlag = engine.modelFlag || (preset && preset.modelFlag);
  if (commandTemplate) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'didit-engine-'));
    const promptFile = path.join(dir, 'prompt.md');
    const schemaFile = path.join(dir, 'schema.json');
    const outputFile = path.join(dir, 'answer.txt');
    // Other agents get the schema in the prompt; didit then pulls the JSON out of the answer.
    const fullPrompt = `${prompt}\n\n## JSON schema of your answer\n\n\`\`\`json\n${JSON.stringify(schema, null, 2)}\n\`\`\`\n`;
    fs.writeFileSync(promptFile, fullPrompt);
    fs.writeFileSync(schemaFile, JSON.stringify(schema));
    const usesOutputFile = commandTemplate.some((a) => a.includes('{outputFile}'));
    const command = commandTemplate
      .flatMap((a) => (a === '{modelArgs}' ? (engine.model && modelFlag ? [modelFlag, engine.model] : []) : [a]))
      .map((a) =>
        a.replaceAll('{promptFile}', promptFile).replaceAll('{schemaFile}', schemaFile).replaceAll('{outputFile}', outputFile).replaceAll('{model}', model || ''),
      );
    try {
      const res = await runAsync(command, { cwd: root, env, input: fullPrompt, timeoutMs });
      if (res.timedOut) return { ok: false, error: 'timeout', cost: 0, ms: res.ms };
      if (res.code === -1 && /ENOENT/.test(res.stderr)) return { ok: false, error: `"${command[0]}" not found`, cost: 0, ms: res.ms };
      const answer = usesOutputFile && fs.existsSync(outputFile) ? fs.readFileSync(outputFile, 'utf8') : res.stdout;
      if (res.code !== 0 && !answer.trim()) return { ok: false, error: truncate(res.stderr.trim() || `exit ${res.code}`, 300), cost: 0, ms: res.ms };
      return { ...parseEngineOutput(answer), ms: res.ms };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  const bin = engine.claudeBin || 'claude';
  const wantRestricted = engine.restricted !== false && !restrictedUnsupported;
  let res = await runAsync([bin, ...claudeArgs(config, model, schema, { restricted: wantRestricted })], { cwd: root, env, input: prompt, timeoutMs });
  if (wantRestricted && res.code !== 0 && /unknown option.*--restricted|--restricted/i.test(res.stderr)) {
    restrictedUnsupported = true;
    res = await runAsync([bin, ...claudeArgs(config, model, schema, { restricted: false })], { cwd: root, env, input: prompt, timeoutMs });
  }
  if (res.timedOut) return { ok: false, error: 'timeout', cost: 0, ms: res.ms };
  if (res.code === -1 && /ENOENT/.test(res.stderr)) return { ok: false, error: `"${bin}" not found`, cost: 0, ms: res.ms };
  if (!res.stdout.trim()) return { ok: false, error: truncate(res.stderr.trim() || `exit ${res.code}`, 300), cost: 0, ms: res.ms };
  return { ...parseEngineOutput(res.stdout), ms: res.ms };
}
