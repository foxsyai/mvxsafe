// Runs one step of a workflow exactly as it is written under .github/workflows,
// outside GitHub. For the review workflow the step runs in a throwaway
// repository whose HEAD is a merge commit (HEAD^1 the base, HEAD^2 the pull
// request), which is what its checkout of refs/pull/<n>/merge leaves. Nothing
// here calls the network, and every folder made here is removed again.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// src/__audit__/dec05/ops/lib -> the repository root is five levels up.
export const root = join(__dirname, '..', '..', '..', '..', '..');

const read = (file: string, override?: string) =>
  readFileSync(override ?? join(root, '.github', 'workflows', file), 'utf8');

// REVIEW_WORKFLOW=<file> or REPORT_WORKFLOW=<file> runs these proofs against
// another copy of a workflow: a mended one, to show that a proof passes once
// the step is fixed.
export const workflow = read('claude-review.yml', process.env.REVIEW_WORKFLOW);
export const reportWorkflow = read(
  'report-ci.yml',
  process.env.REPORT_WORKFLOW
);

const indentOf = (line: string) => line.search(/\S/);

// The lines of the step with this name, up to the next step.
const stepLines = (name: string, text: string): string[] => {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  if (start < 0) {
    throw new Error(`the workflow has no step named "${name}"`);
  }
  const out = [lines[start]];
  for (let i = start + 1; i < lines.length; i++) {
    // The next step, a comment above it, or the end of the job.
    if (lines[i].trim() && indentOf(lines[i]) <= indentOf(lines[start])) {
      break;
    }
    out.push(lines[i]);
  }
  return out;
};

// The block under `key:` in those lines, without its indentation.
const block = (lines: string[], key: RegExp): string[] => {
  const at = lines.findIndex((l) => key.test(l));
  if (at < 0) {
    return [];
  }
  const body: string[] = [];
  for (let i = at + 1; i < lines.length; i++) {
    if (lines[i].trim() && indentOf(lines[i]) <= indentOf(lines[at])) {
      break;
    }
    body.push(lines[i]);
  }
  const indent = Math.min(
    ...body.filter((l) => l.trim()).map((l) => indentOf(l))
  );
  return body.map((l) => l.slice(indent));
};

/**
 * The `run: |` script of the step with this name, without its indentation. A
 * script that other steps reuse is written `run: &name |`.
 */
export const stepScript = (name: string, text = workflow): string => {
  const body = block(stepLines(name, text), /^\s+run: (&[\w-]+ )?\|\s*$/);
  if (!body.length) {
    throw new Error(`the step "${name}" has no run script`);
  }
  return body.join('\n');
};

/** The `env:` of the step: each name with the expression the workflow gives it. */
export const stepEnv = (
  name: string,
  text = workflow
): Record<string, string> =>
  Object.fromEntries(
    block(stepLines(name, text), /^\s+env:\s*$/)
      .filter((l) => /^[A-Za-z_][A-Za-z0-9_]*:/.test(l))
      .map((l) => {
        const colon = l.indexOf(':');
        return [l.slice(0, colon), l.slice(colon + 1).trim()];
      })
  );

// The user's own git settings (signing, hooks, templates) stay out of it.
const hermetic = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1'
};

const made = new Set<string>();
const remove = (dir: string) => {
  rmSync(dir, { recursive: true, force: true });
  made.delete(dir);
};
// Also when the run is cut short.
process.on('exit', () => made.forEach(remove));

/** A new empty folder, handed to `fn` and removed afterwards. */
export const withFolder = <T>(fn: (dir: string) => T): T => {
  const dir = mkdtempSync(join(tmpdir(), 'ops-review-step-'));
  made.add(dir);
  try {
    return fn(dir);
  } finally {
    remove(dir);
  }
};

// What main carries in the places these proofs look at.
const base: Record<string, string> = {
  'AGENTS.md': '# Guidance for agents working in this repository\n',
  'CLAUDE.md': '@AGENTS.md\n',
  '.github/workflows/ci.yml': 'name: CI\n',
  'scripts/ci/review_gate.py': '# the workspace gate\n',
  'src/multisig/actions.ts': 'export const fee = 1;\n'
};

/**
 * A repository whose HEAD merges a pull request that brings `changes`
 * (path -> new content) onto the base above.
 */
export const withMerge = <T>(
  changes: Record<string, string>,
  fn: (dir: string) => T
): T =>
  withFolder((dir) => {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', dir, ...args], {
        encoding: 'utf8',
        env: { ...process.env, ...hermetic },
        stdio: ['ignore', 'pipe', 'pipe']
      });
    const put = (path: string, text: string) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'proof@example.invalid');
    git('config', 'user.name', 'proof');
    Object.entries(base).forEach(([path, text]) => put(path, text));
    git('add', '-A', '-f');
    git('commit', '-q', '-m', 'main');
    git('checkout', '-q', '-b', 'pull-request');
    Object.entries(changes).forEach(([path, text]) => put(path, text));
    git('add', '-A', '-f');
    git('commit', '-q', '-m', 'the pull request');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'the merge', 'pull-request');
    return fn(dir);
  });

/** Runs the named step in `cwd` with the shell options of a GitHub runner. */
export const runStep = (
  name: string,
  cwd: string,
  env: Record<string, string> = {},
  text = workflow
) => {
  const run = spawnSync(
    'bash',
    [
      '--noprofile',
      '--norc',
      '-e',
      '-o',
      'pipefail',
      '-c',
      stepScript(name, text)
    ],
    { cwd, encoding: 'utf8', env: { ...process.env, ...hermetic, ...env } }
  );
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
};
