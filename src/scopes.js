import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from './util.js';

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadDir(dir, origin) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith('.md')) continue;
    const { data, body } = parseFrontmatter(fs.readFileSync(path.join(dir, name), 'utf8'));
    out.push({
      name: data.name || name.replace(/\.md$/, ''),
      title: data.title || data.name || name.replace(/\.md$/, ''),
      when: data.when || 'always',
      model: data.model || null,
      label: data.label || null,
      enabled: data.enabled !== false,
      body: body.trim(),
      origin,
    });
  }
  return out;
}

/**
 * Built-in scopes plus the project's own in .didit/scopes/. A project scope with the same name
 * replaces the built-in one, so teams can rewrite any reviewer.
 */
export function loadScopes(root, config) {
  const builtIn = loadDir(path.join(PACKAGE_ROOT, 'scopes'), 'built-in');
  const custom = loadDir(path.join(root, '.didit', 'scopes'), 'project');
  const byName = new Map();
  for (const s of [...builtIn, ...custom]) byName.set(s.name, s);
  const order = config.scopes || [];
  const wanted = new Set(order);
  const rank = (s) => (order.includes(s.name) ? order.indexOf(s.name) : order.length);
  return [...byName.values()]
    .filter((s) => (s.origin === 'project' ? s.enabled : wanted.has(s.name)))
    .sort((a, b) => rank(a) - rank(b));
}

export function readPrompt(name) {
  return fs.readFileSync(path.join(PACKAGE_ROOT, 'prompts', `${name}.md`), 'utf8');
}

export function fill(template, vars) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] !== undefined && vars[k] !== null && vars[k] !== '' ? String(vars[k]) : '(none)'));
}
