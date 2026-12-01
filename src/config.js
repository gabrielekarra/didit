import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './util.js';

export const DEFAULTS = {
  base: 'auto',
  language: 'auto',
  testCommand: null,
  scopes: ['request', 'core', 'tests', 'simplicity', 'risk', 'previous'],
  models: { default: 'sonnet', core: 'opus', verify: 'sonnet' },
  blockOn: ['blocker'],
  maxRounds: 3,
  hook: { enabled: true },
  verify: true,
  concurrency: 5,
  engine: { type: 'claude', command: null, extraArgs: [] },
  timeouts: { reviewerSeconds: 900, testSeconds: 600 },
  deep: {
    enabled: false,
    regressionCommand: null,
    mutationCommand: null,
    maxMutants: 20,
    linkPaths: ['node_modules', '.venv', 'venv', 'vendor'],
  },
  labels: {},
  projectDocs: ['CLAUDE.md', 'AGENTS.md', '.github/copilot-instructions.md', 'CONTRIBUTING.md'],
};

export function configPath(root) {
  return path.join(root, '.didit', 'config.json');
}

function merge(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = merge(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function loadConfig(root) {
  const user = readJson(configPath(root), {});
  return merge(DEFAULTS, user);
}

/** Best guess of the command that runs the project's tests once (no watch mode). */
export function detectTestCommand(root) {
  const pkg = readJson(path.join(root, 'package.json'), null);
  if (pkg && pkg.scripts) {
    const runner = fs.existsSync(path.join(root, 'pnpm-lock.yaml'))
      ? 'pnpm'
      : fs.existsSync(path.join(root, 'yarn.lock'))
        ? 'yarn'
        : fs.existsSync(path.join(root, 'bun.lockb')) || fs.existsSync(path.join(root, 'bun.lock'))
          ? 'bun'
          : 'npm';
    for (const name of ['test:unit', 'test']) {
      const script = pkg.scripts[name];
      if (!script || /no test specified/.test(script)) continue;
      const cmd = runner === 'npm' ? `npm run ${name}` : `${runner} run ${name}`;
      // vitest/jest default to watch mode in a terminal: force a single run.
      if (/\bvitest\b(?!\s+run)/.test(script)) return `${cmd} -- --run`;
      if (/\bjest\b/.test(script) && !/--watch/.test(script)) return `${cmd} -- --watchAll=false`;
      return cmd;
    }
  }
  if (['pytest.ini', 'pyproject.toml', 'setup.cfg', 'tox.ini'].some((f) => fs.existsSync(path.join(root, f)))) {
    return 'python -m pytest -q';
  }
  if (fs.existsSync(path.join(root, 'pom.xml'))) return fs.existsSync(path.join(root, 'mvnw')) ? './mvnw -q test' : 'mvn -q test';
  if (fs.existsSync(path.join(root, 'build.gradle')) || fs.existsSync(path.join(root, 'build.gradle.kts'))) {
    return fs.existsSync(path.join(root, 'gradlew')) ? './gradlew test' : 'gradle test';
  }
  if (fs.existsSync(path.join(root, 'go.mod'))) return 'go test ./...';
  if (fs.existsSync(path.join(root, 'Cargo.toml'))) return 'cargo test';
  return null;
}

/** Template for running only some test files, used by the regression check. */
export function detectRegressionCommand(root, testCommand) {
  const pkg = readJson(path.join(root, 'package.json'), null);
  const deps = pkg ? { ...pkg.dependencies, ...pkg.devDependencies } : {};
  if (deps.vitest) return 'npx vitest run {files}';
  if (deps.jest) return 'npx jest {files}';
  if (deps.mocha) return 'npx mocha {files}';
  if (testCommand && /pytest/.test(testCommand)) return 'python -m pytest -q {files}';
  if (testCommand && /^go test/.test(testCommand)) return null;
  if (pkg && /node --test/.test((pkg.scripts || {}).test || '')) return 'node --test {files}';
  return null;
}
