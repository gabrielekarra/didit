import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Run a program synchronously without a shell. Throws on non-zero exit unless allowFail. */
export function run(cmd, args, { cwd, env, input, allowFail = false, maxBuffer = 256 * 1024 * 1024 } = {}) {
  const res = spawnSync(cmd, args, {
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    input,
    encoding: 'utf8',
    maxBuffer,
  });
  if (res.error) {
    if (allowFail) return { code: -1, stdout: '', stderr: String(res.error.message) };
    throw res.error;
  }
  if (res.status !== 0 && !allowFail) {
    const err = new Error(`${cmd} ${args.join(' ')} failed (${res.status}): ${res.stderr || res.stdout}`);
    err.code = res.status;
    throw err;
  }
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

/**
 * Run a command asynchronously with a timeout. `command` is either an array (no shell)
 * or a string (run through the shell, like a user-configured test command).
 */
export function runAsync(command, { cwd, env, input, timeoutMs = 600_000 } = {}) {
  return new Promise((resolve) => {
    const useShell = typeof command === 'string';
    const fullEnv = { ...process.env, ...env };
    // Set when didit itself runs under `node --test`; it would change how a nested test run reports.
    delete fullEnv.NODE_TEST_CONTEXT;
    const child = useShell
      ? spawn(command, { cwd, env: fullEnv, shell: true, detached: process.platform !== 'win32' })
      : spawn(command[0], command.slice(1), { cwd, env: fullEnv, detached: process.platform !== 'win32' });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const started = Date.now();
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      stdout += d;
      if (stdout.length > 20_000_000) stdout = stdout.slice(-10_000_000);
    });
    child.stderr.on('data', (d) => {
      stderr += d;
      if (stderr.length > 20_000_000) stderr = stderr.slice(-10_000_000);
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + String(e.message), timedOut, ms: Date.now() - started });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: timedOut ? -1 : code, stdout, stderr, timedOut, ms: Date.now() - started });
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

export function sha(text, len = 12) {
  return createHash('sha256').update(text).digest('hex').slice(0, len);
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

export function readText(file, fallback = '') {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
}

export function tail(text, lines = 40) {
  const all = String(text || '').trimEnd().split('\n');
  return all.slice(-lines).join('\n');
}

export function truncate(text, max) {
  const s = String(text || '');
  if (s.length <= max) return s;
  return s.slice(0, max) + `\n…[truncated ${s.length - max} chars]`;
}

/** Run async tasks with a concurrency limit, preserving order of results. */
export async function pool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return results;
}

export function formatDuration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${String(s % 60).padStart(2, '0')}s`;
}

/** Minimal frontmatter parser: `key: value` lines between --- fences. */
export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { data: {}, body: text };
  const data = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    let v = kv[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (v === 'true') v = true;
    else if (v === 'false') v = false;
    else if (v.startsWith('[') && v.endsWith(']')) v = v.slice(1, -1).split(',').map((x) => x.trim()).filter(Boolean);
    data[kv[1]] = v;
  }
  return { data, body: text.slice(m[0].length) };
}
