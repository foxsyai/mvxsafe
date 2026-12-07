/**
 * @jest-environment node
 */
// Every action the workflows use runs on Node.js 24. GitHub deprecated Node.js
// 20 for actions and runs such an action on Node.js 24 anyway, with a warning
// on every run (seen on 7 Dec 2026 for checkout v4.4.0, setup-node v4.4.0,
// pnpm/action-setup v4.3.0 and create-github-app-token v2.2.2). Each action is
// pinned by commit with its version after it (OPX-04); the version says which
// Node.js it runs on, as its action.yml at that commit says (`runs.using`).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from '__audit__/dec05/ops/lib/reviewStep';

const folder = join(root, '.github', 'workflows');
const files = readdirSync(folder).filter((f) => /\.ya?ml$/.test(f));
const text = (file: string) => readFileSync(join(folder, file), 'utf8');

// For each action: the first major version whose action.yml says
// `using: node24`, or 'composite' for an action that runs no Node.js of its
// own (anthropics/claude-code-action: its one action, oven-sh/setup-bun at the
// commit it pins, runs on node24).
const NODE24: Record<string, number | 'composite'> = {
  'actions/checkout': 5,
  'actions/setup-node': 5,
  'pnpm/action-setup': 5,
  'actions/create-github-app-token': 3,
  'anthropics/claude-code-action': 'composite'
};

type Use = {
  file: string;
  action: string;
  commit: string;
  version: string;
  line: string;
};

const uses: Use[] = files.flatMap((file) =>
  text(file)
    .split('\n')
    .filter((l) => /^\s*(- )?uses:/.test(l))
    .map((line) => {
      const m = line.match(
        /uses:\s*([\w.-]+\/[\w.-]+)@([0-9a-f]{40})\s+#\s+(v\d+\.\d+\.\d+)\s*$/
      );
      return {
        file,
        action: m?.[1] ?? '',
        commit: m?.[2] ?? '',
        version: m?.[3] ?? '',
        line: line.trim()
      };
    })
);

describe('every action runs on Node.js 24', () => {
  it('reads every action as owner/name@commit # vX.Y.Z (control)', () => {
    expect(uses.length).toBeGreaterThan(10);
    expect(uses.filter((u) => !u.version).map((u) => u.line)).toEqual([]);
  });

  it('knows the runtime of every action in use', () => {
    const unknown = uses.filter((u) => !(u.action in NODE24));
    expect(unknown.map((u) => `${u.file}: ${u.action}`)).toEqual([]);
  });

  it('uses no version of an action that runs on Node.js 20', () => {
    const old = uses.filter((u) => {
      const first = NODE24[u.action];
      return (
        typeof first === 'number' &&
        Number(u.version.slice(1).split('.')[0]) < first
      );
    });
    expect(old.map((u) => `${u.file}: ${u.action} ${u.version}`)).toEqual([]);
  });

  it('pins each action to one commit and one version in every workflow', () => {
    const seen = new Map<string, Set<string>>();
    uses.forEach((u) =>
      seen.set(
        u.action,
        (seen.get(u.action) ?? new Set()).add(`${u.commit} ${u.version}`)
      )
    );
    const split = [...seen].filter(([, pins]) => pins.size > 1);
    expect(split.map(([action, pins]) => `${action}: ${[...pins]}`)).toEqual(
      []
    );
  });
});

// mvxsafe itself is tested on the Node.js that builds the signed releases
// (docs/RELEASING.md): Node.js 22. Node.js 20 reached its end of life in April
// 2026, and until 7 Dec 2026 CI and the daily audit still ran on it.
describe('CI tests mvxsafe on the Node.js that builds the releases', () => {
  it('sets Node.js 22 in every workflow that sets one', () => {
    const versions = files.flatMap((file) =>
      text(file)
        .split('\n')
        .filter((l) => /^\s+node-version:/.test(l))
        .map((l) => `${file}: ${l.trim()}`)
    );
    expect(versions.length).toBeGreaterThan(1);
    expect(versions.filter((v) => !v.endsWith('node-version: 22'))).toEqual([]);
  });
});

// create-github-app-token v3 deprecates `app-id` ("Use 'client-id' instead"),
// with a warning on every run, first seen on PR #45 on 7 Dec 2026.
describe("the checks App's token is asked for by client ID", () => {
  it('passes client-id from CHECKS_APP_CLIENT_ID and never app-id', () => {
    const steps = files.flatMap((file) => {
      const lines = text(file).split('\n');
      return lines.flatMap((l, i) =>
        /uses:\s*actions\/create-github-app-token@/.test(l)
          ? [`${file}: ${lines.slice(i, i + 8).join('\n')}`]
          : []
      );
    });
    expect(steps.length).toBe(2);
    steps.forEach((s) => {
      expect(s).toMatch(
        /^\s+client-id: \$\{\{ vars\.CHECKS_APP_CLIENT_ID \}\}$/m
      );
      expect(s).not.toMatch(/^\s+app-id:/m);
    });
  });
});
