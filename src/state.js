import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './util.js';

export function stateDir(root) {
  return path.join(root, '.didit', '.state');
}

function stateFile(root) {
  return path.join(stateDir(root), 'state.json');
}

export function loadState(root) {
  return readJson(stateFile(root), { sessions: {}, last: null });
}

export function saveState(root, state) {
  const entries = Object.entries(state.sessions || {}).sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
  state.sessions = Object.fromEntries(entries.slice(0, 20));
  writeJson(stateFile(root), state);
}

export function sessionState(state, sessionId) {
  const key = sessionId || 'manual';
  state.sessions[key] = state.sessions[key] || { rounds: 0, lastHash: null, findings: [] };
  return state.sessions[key];
}

export function writeLastReview(root, text) {
  fs.mkdirSync(stateDir(root), { recursive: true });
  const file = path.join(stateDir(root), 'last-review.md');
  fs.writeFileSync(file, text.endsWith('\n') ? text : text + '\n');
  return file;
}
