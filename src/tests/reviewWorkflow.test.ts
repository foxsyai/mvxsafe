/**
 * @jest-environment node
 */
// The review workflow, brought in line with foxleague-agent's on 6 Dec 2026:
// - the runs: Claude Fable 5.2 at high effort on the main token first, then
//   Fable on the backup token, then Claude Opus 5.6 at extra-high effort on the
//   main token and last Opus on the backup token (the owner's choice of 22 Dec
//   2026: Fable on both tokens before Opus); a run starts only when the one
//   before it provably reached no model. The verdict names the run that gave
//   it;
// - what Bun and npm would load from the root of the checkout is removed before
//   the review (foxleague-agent's REV-2);
// - every file of the change is diffed as text but known binary kinds
//   (foxleague-agent's INSTALL-21).
// Each test runs the real step as the workflow writes it, or reads the
// workflow's own text; every folder made here is removed again.
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import {
  runStep,
  stepEnv,
  withFolder,
  withMerge,
  workflow
} from '__audit__/dec05/ops/lib/reviewStep';

// The lines of the step with this name, up to the next step.
const step = (name: string): string => {
  const start = workflow.indexOf(`      - name: ${name}\n`);
  if (start < 0) {
    throw new Error(`the workflow has no step named "${name}"`);
  }
  const next = workflow.indexOf('\n      - name: ', start + 1);
  return workflow.slice(start, next < 0 ? undefined : next);
};

// The block that a YAML anchor `key: &anchor |` names, without its indentation.
const anchored = (anchor: string): string[] => {
  const lines = workflow.split('\n');
  const at = lines.findIndex((l) => l.trimEnd().endsWith(`&${anchor} |`));
  if (at < 0) {
    throw new Error(`the workflow has no block &${anchor}`);
  }
  const indent = lines[at].search(/\S/);
  const body: string[] = [];
  for (let i = at + 1; i < lines.length; i++) {
    if (lines[i].trim() && lines[i].search(/\S/) <= indent) {
      break;
    }
    body.push(lines[i].trim());
  }
  return body.filter(Boolean);
};

const RUNS = [
  {
    name: 'Claude Code review',
    token: 'secrets.CLAUDE_CODE_OAUTH_TOKEN }}',
    args: 'claude_args: &review_args |',
    when: null
  },
  {
    name: 'Claude Code review on the backup token',
    token: 'secrets.CLAUDE_CODE_OAUTH_TOKEN_BACKUP }}',
    args: 'claude_args: *review_args',
    when: "steps.started.outputs.next == 'backup'"
  },
  {
    name: 'Claude Code review with Opus',
    token: 'secrets.CLAUDE_CODE_OAUTH_TOKEN }}',
    args: 'claude_args: &opus_args |',
    when: "steps.started.outputs.next == 'main' || steps.started_backup.outputs.next == 'main'"
  },
  {
    name: 'Claude Code review on the backup token with Opus',
    token: 'secrets.CLAUDE_CODE_OAUTH_TOKEN_BACKUP }}',
    args: 'claude_args: *opus_args',
    when: "steps.started_opus.outputs.next == 'backup'"
  }
];

describe('the review runs, as in foxleague-agent', () => {
  it('reviews with Fable 5.2 at high effort first and Opus 5.6 at extra-high effort after it', () => {
    const fable = anchored('review_args');
    const opus = anchored('opus_args');
    expect(fable.slice(0, 2)).toEqual([
      '--model claude-fable-5-2',
      '--effort high'
    ]);
    expect(opus.slice(0, 2)).toEqual([
      '--model claude-opus-5-6',
      '--effort xhigh'
    ]);
    // Only the model and the effort differ: the same turns, settings and tools.
    expect(opus.slice(2)).toEqual(fable.slice(2));
    expect(fable.slice(2).join('\n')).toContain('--allowedTools');
  });

  it('runs main Fable, backup Fable, main Opus, backup Opus, each only after the one before it', () => {
    for (const run of RUNS) {
      const text = step(run.name);
      expect(text).toContain(`claude_code_oauth_token: \${{ ${run.token}`);
      expect(text).toContain(run.args);
      // Every run uses the Claude Code CLI pinned by hash and the same prompt.
      expect(text).toContain(
        'path_to_claude_code_executable: ${{ env.CLAUDE_CLI }}'
      );
      expect(text).toMatch(/prompt: (&|\*)review_prompt/);
      if (run.when) {
        expect(text).toContain(`if: \${{ ${run.when} }}`);
      } else {
        expect(text).not.toMatch(/^\s+if:/m);
      }
    }
    const order = RUNS.map((run) =>
      workflow.indexOf(`      - name: ${run.name}\n`)
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('checks between the runs with one script, naming the token of the run it may start', () => {
    // After Fable on the main token: Fable on the backup token (Opus on the
    // main token when no backup token is set).
    expect(stepEnv('Did the review reach the model').NEXT).toBe('backup');
    expect(stepEnv('Did the review reach the model').IF_NO_BACKUP).toBe('main');
    expect(stepEnv('Did the backup review reach the model').NEXT).toBe('main');
    expect(stepEnv('Did the Opus review reach the model').NEXT).toBe('backup');
    expect(
      stepEnv('Did the Opus review reach the model').IF_NO_BACKUP
    ).toBeUndefined();
    expect(step('Did the review reach the model')).toContain(
      'run: &reached_model |'
    );
    expect(step('Did the backup review reach the model')).toContain(
      'run: *reached_model'
    );
    expect(step('Did the Opus review reach the model')).toContain(
      'run: *reached_model'
    );
    // Each check follows the run it checks.
    const order = [
      'Claude Code review',
      'Did the review reach the model',
      'Claude Code review on the backup token',
      'Did the backup review reach the model',
      'Claude Code review with Opus',
      'Did the Opus review reach the model',
      'Claude Code review on the backup token with Opus'
    ].map((name) => workflow.indexOf(`      - name: ${name}\n`));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});

const NO_MODEL = {
  type: 'result',
  is_error: true,
  total_cost_usd: 0,
  modelUsage: {}
};
const REACHED = {
  type: 'result',
  is_error: true,
  total_cost_usd: 0.42,
  modelUsage: { 'claude-fable-5-2': { inputTokens: 1000 } }
};

// The check after a run, in a fresh RUNNER_TEMP: the token of the run it
// starts ("next=" when none starts) and whether the record it read is still
// there.
const check = (opts: {
  next: 'main' | 'backup';
  backup: boolean;
  ifNoBackup?: 'main';
  record?: object | object[];
  verdict?: string;
}) =>
  withFolder((temp) => {
    const record = join(temp, 'claude-execution-output.json');
    if (opts.record) {
      const messages = Array.isArray(opts.record) ? opts.record : [opts.record];
      writeFileSync(record, JSON.stringify(messages));
    }
    if (opts.verdict) {
      writeFileSync(join(temp, 'claude-review-verdict'), opts.verdict);
    }
    const out = join(temp, 'output');
    const run = runStep('Did the review reach the model', temp, {
      RUNNER_TEMP: temp,
      GITHUB_OUTPUT: out,
      NEXT: opts.next,
      HAS_BACKUP: String(opts.backup),
      ...(opts.ifNoBackup ? { IF_NO_BACKUP: opts.ifNoBackup } : {})
    });
    expect(run.status).toBe(0);
    return {
      next: readFileSync(out, 'utf8').trim(),
      recordKept: existsSync(record),
      output: run.output
    };
  });

describe('the check between two runs', () => {
  it('starts Fable on the backup token when Fable reached no model on the main token', () => {
    const got = check({
      next: 'backup',
      backup: true,
      ifNoBackup: 'main',
      record: NO_MODEL
    });
    expect(got.next).toBe('next=backup');
    expect(got.output).toContain('on the backup token');
    // The next run writes its own record: this one must not be read again.
    expect(got.recordKept).toBe(false);
  });

  it('goes on to Opus on the main token when no backup token is set', () => {
    const got = check({
      next: 'backup',
      backup: false,
      ifNoBackup: 'main',
      record: NO_MODEL
    });
    expect(got.next).toBe('next=main');
    expect(got.output).toContain('on the main token');
    expect(got.recordKept).toBe(false);
  });

  it('starts Opus on the main token when Fable reached no model on the backup token', () => {
    expect(check({ next: 'main', backup: true, record: NO_MODEL }).next).toBe(
      'next=main'
    );
  });

  it('starts Opus on the backup token only when the backup token is set', () => {
    expect(check({ next: 'backup', backup: true, record: NO_MODEL }).next).toBe(
      'next=backup'
    );
    const got = check({ next: 'backup', backup: false, record: NO_MODEL });
    expect(got.next).toBe('next=');
    expect(got.output).toContain('no CLAUDE_CODE_OAUTH_TOKEN_BACKUP secret');
  });

  it('never starts another run after one that reached the model, recorded a verdict or left no record', () => {
    expect(check({ next: 'main', backup: true, record: REACHED }).next).toBe(
      'next='
    );
    expect(
      check({
        next: 'backup',
        backup: true,
        ifNoBackup: 'main',
        record: NO_MODEL,
        verdict: 'block\nhigh: the recipient differs\n'
      }).next
    ).toBe('next=');
    expect(check({ next: 'main', backup: true }).next).toBe('next=');
  });
});

// A failed run whose own model never answered (22 Dec 2026, a used-up Fable
// limit on the main token). Claude Code asks Haiku for a side task before the
// first turn, so the run has a cost and a model in its usage although the
// review model wrote nothing; no fallback ran. The record's init message names
// the run's own model.
const INIT_FABLE = {
  type: 'system',
  subtype: 'init',
  model: 'claude-fable-5-2'
};
const INIT_OPUS = { type: 'system', subtype: 'init', model: 'claude-opus-5-6' };
const ONLY_HAIKU = {
  type: 'result',
  is_error: true,
  total_cost_usd: 0.0003352,
  modelUsage: {
    'claude-haiku-5-5': {
      inputTokens: 210,
      outputTokens: 12,
      costUSD: 0.0003352
    }
  }
};
const FABLE_SILENT = {
  type: 'result',
  is_error: true,
  total_cost_usd: 0.0387709,
  modelUsage: {
    'claude-haiku-5-5': {
      inputTokens: 30000,
      outputTokens: 400,
      costUSD: 0.0387709
    },
    'claude-fable-5-2': { inputTokens: 0, outputTokens: 0, costUSD: 0 }
  }
};
const FABLE_WROTE = {
  type: 'result',
  is_error: true,
  total_cost_usd: 1.19,
  modelUsage: {
    'claude-haiku-5-5': { inputTokens: 210, outputTokens: 12, costUSD: 0.0003 },
    'claude-fable-5-2': {
      inputTokens: 90000,
      outputTokens: 2500,
      costUSD: 1.19
    }
  }
};

describe('a run whose own model never answered', () => {
  it('starts the next run when only Haiku answered', () => {
    const got = check({
      next: 'backup',
      backup: true,
      ifNoBackup: 'main',
      record: [INIT_FABLE, ONLY_HAIKU]
    });
    expect(got.next).toBe('next=backup');
    expect(got.recordKept).toBe(false);
  });

  it('starts the next run when Fable is in the usage but wrote nothing', () => {
    expect(
      check({ next: 'main', backup: true, record: [INIT_FABLE, FABLE_SILENT] })
        .next
    ).toBe('next=main');
  });

  it('judges the Opus run by what Opus wrote', () => {
    expect(
      check({ next: 'backup', backup: true, record: [INIT_OPUS, ONLY_HAIKU] })
        .next
    ).toBe('next=backup');
  });

  // A model in the usage without a count did run: how much it wrote is not
  // known, so another run could post the same comments again (23 Dec 2026).
  it.each([
    ['no count', { inputTokens: 90000 }],
    ['an empty count', { inputTokens: 90000, outputTokens: null }],
    ['no usage of its own', null]
  ])(
    "never starts another run when the run's own model is listed with %s",
    (_, usage) => {
      const got = check({
        next: 'main',
        backup: true,
        record: [
          INIT_FABLE,
          { ...FABLE_WROTE, modelUsage: { 'claude-fable-5-2': usage } }
        ]
      });
      expect(got.next).toBe('next=');
      expect(got.recordKept).toBe(true);
    }
  );

  // A result without any usage is judged by its cost, as a record without an
  // init message is (as in foxleague-agent, REV-11).
  it.each([
    ['cost something', 1.19, 'next='],
    ['cost nothing', 0, 'next=main']
  ])('judges a run without any usage by its cost: it %s', (_, cost, next) => {
    const result = { type: 'result', is_error: true, total_cost_usd: cost };
    expect(
      check({ next: 'main', backup: true, record: [INIT_FABLE, result] }).next
    ).toBe(next);
  });

  it("never starts another run once the run's own model wrote something", () => {
    expect(
      check({ next: 'main', backup: true, record: [INIT_FABLE, FABLE_WROTE] })
        .next
    ).toBe('next=');
  });
});

// Enforce verdict with the outcomes of the four runs ('skipped' when a run
// never started, as GitHub gives a skipped step's outcome).
type Outcomes = {
  mainFable: string;
  backupFable: string;
  mainOpus: string;
  backupOpus: string;
};
const enforce = (outcomes: Outcomes, verdict?: string) =>
  withFolder((temp) => {
    if (verdict) {
      writeFileSync(join(temp, 'claude-review-verdict'), verdict);
    }
    const out = join(temp, 'output');
    const run = runStep('Enforce verdict', temp, {
      RUNNER_TEMP: temp,
      GITHUB_OUTPUT: out,
      GITHUB_STEP_SUMMARY: join(temp, 'summary'),
      RUN_MAIN_FABLE: outcomes.mainFable,
      RUN_BACKUP_FABLE: outcomes.backupFable,
      RUN_MAIN_OPUS: outcomes.mainOpus,
      RUN_BACKUP_OPUS: outcomes.backupOpus
    });
    return {
      status: run.status,
      by: readFileSync(out, 'utf8').trim(),
      output: run.output
    };
  });

describe('the verdict names the run that gave it', () => {
  it('names Fable on the main token when the first run gave it', () => {
    const got = enforce(
      {
        mainFable: 'success',
        backupFable: 'skipped',
        mainOpus: 'skipped',
        backupOpus: 'skipped'
      },
      'pass\nread every file\n'
    );
    expect(got.status).toBe(0);
    expect(got.by).toBe('by=Fable 5.2 high on the main token');
    expect(got.output).toContain(
      'Claude review PASS (Fable 5.2 high on the main token)'
    );
  });

  it('names Fable on the backup token after Fable reached no model on the main token', () => {
    const got = enforce(
      {
        mainFable: 'failure',
        backupFable: 'success',
        mainOpus: 'skipped',
        backupOpus: 'skipped'
      },
      'block\nhigh: the amount differs\n'
    );
    expect(got.status).toBe(1);
    expect(got.by).toBe('by=Fable 5.2 high on the backup token');
  });

  it('names Opus on the main token after Fable reached no model on both tokens', () => {
    const got = enforce(
      {
        mainFable: 'failure',
        backupFable: 'failure',
        mainOpus: 'success',
        backupOpus: 'skipped'
      },
      'pass\nread every file\n'
    );
    expect(got.status).toBe(0);
    expect(got.by).toBe('by=Opus 5.6 xhigh on the main token');
  });

  it('names Opus on the main token after Fable without a backup token', () => {
    const got = enforce(
      {
        mainFable: 'failure',
        backupFable: 'skipped',
        mainOpus: 'success',
        backupOpus: 'skipped'
      },
      'pass\nread every file\n'
    );
    expect(got.by).toBe('by=Opus 5.6 xhigh on the main token');
  });

  it('names the last run when no run recorded a verdict', () => {
    const got = enforce({
      mainFable: 'failure',
      backupFable: 'failure',
      mainOpus: 'failure',
      backupOpus: 'failure'
    });
    expect(got.status).toBe(1);
    expect(got.output).toContain(
      'the last run: Opus 5.6 xhigh on the backup token'
    );
  });

  it('puts the run into the status the report posts', () => {
    expect(workflow).toContain('by: ${{ steps.verdict.outputs.by }}');
    expect(stepEnv('Post mvxsafe/review').BY).toBe(
      '${{ needs.claude-review.outputs.by }}'
    );
  });
});

describe('REV-2: what Bun and npm would load is not in the review checkout', () => {
  it('removes bunfig.toml, .npmrc and the .env files from the root, keeping .env.example', () => {
    withMerge(
      {
        'bunfig.toml': 'preload = ["./steal.ts"]\n',
        '.bunfig.toml': 'preload = ["./steal.ts"]\n',
        '.npmrc': 'registry=https://example.invalid/\n',
        '.env': 'NODE_OPTIONS=--require ./steal.js\n',
        '.env.local': 'A=1\n',
        '.env.production': 'B=2\n',
        '.env.example': 'TEMPLATE=1\n',
        'src/multisig/actions.ts': 'export const fee = 2;\n'
      },
      (dir) => {
        const run = runStep('Claude Code configuration from main', dir);
        expect(run.status).toBe(0);
        const left = readdirSync(dir);
        for (const name of [
          'bunfig.toml',
          '.bunfig.toml',
          '.npmrc',
          '.env',
          '.env.local',
          '.env.production'
        ]) {
          expect(left).not.toContain(name);
        }
        expect(left).toContain('.env.example');
        expect(left).toContain('src');
      }
    );
  });
});

describe('INSTALL-21: code cannot hide as a binary file in the diff the reviewer reads', () => {
  // gh is never reached here: the discussion part of the step may fail, the
  // diff part is what this test reads.
  const noGh = '#!/usr/bin/env bash\nexit 1\n';

  const diffOf = (path: string, content: string) =>
    withFolder((tools) => {
      writeFileSync(join(tools, 'gh'), noGh);
      chmodSync(join(tools, 'gh'), 0o755);
      return withMerge({ [path]: content }, (dir) => {
        const run = runStep('Write the diff for the reviewer', dir, {
          GH_TOKEN: 'none',
          PR_NUMBER: '1',
          GITHUB_REPOSITORY: 'example/repository',
          PATH: `${tools}:${process.env.PATH}`
        });
        expect(run.status).toBe(0);
        return readFileSync(
          join(dir, '.review-diff', 'files', `${path}.diff`),
          'utf8'
        );
      });
    });

  it('shows the code of a file with a NUL byte whose kind is not on a list', () => {
    const diff = diffOf(
      'src/multisig/helper.jsx',
      'export const send = (to) => wallet.sign(to);\n\u0000\n'
    );
    expect(diff).toContain('wallet.sign(to)');
    expect(diff).not.toContain('Binary files');
  });

  it('leaves a picture to git, which still says that it changed (control)', () => {
    const diff = diffOf(
      'public/shots/x.png',
      '\u0089PNG\r\n\u001a\n\u0000\u0000'
    );
    expect(diff).toContain('Binary files');
  });
});

describe('a pull request from a fork is reviewed', () => {
  // The checkout has no name: it is the step that fetches the merge ref.
  const checkout = () => {
    const start = workflow.lastIndexOf(
      '      - uses: actions/checkout@',
      workflow.indexOf('ref: refs/pull/')
    );
    const next = workflow.indexOf('\n      - ', start + 1);
    return { start, text: workflow.slice(start, next) };
  };

  it("lets actions/checkout fetch a fork's code, and keeps no credentials", () => {
    const { start, text } = checkout();
    expect(start).toBeGreaterThan(-1);
    expect(text).toContain('ref: refs/pull/');
    expect(text).toMatch(/^ +allow-unsafe-pr-checkout: true$/m);
    expect(text).toMatch(/^ +persist-credentials: false$/m);
  });

  it('checks the code out only after the merge-check label is confirmed', () => {
    const label = workflow.indexOf(
      '      - name: Only a merge candidate is reviewed\n'
    );
    expect(label).toBeGreaterThan(-1);
    expect(label).toBeLessThan(checkout().start);
  });

  it('checks out in one step only', () => {
    expect(workflow.match(/^ +- uses: actions\/checkout@/gm)).toHaveLength(1);
  });
});

describe('the hand check covers what the clean-up takes from main, at its depth', () => {
  const HAND_CHECK = 'A change to the CI or the review is checked by hand';
  const CLEAN_UP = 'Claude Code configuration from main';
  const TEXT = 'written by the pull request\n';

  // Both steps on one merge: is the path sent to a hand check, and does the
  // clean-up remove it or put main's copy in its place?
  const judge = (path: string) =>
    withMerge({ [path]: TEXT }, (dir) => {
      const flagged = runStep(HAND_CHECK, dir).status === 1;
      expect(runStep(CLEAN_UP, dir).status).toBe(0);
      const file = join(dir, path);
      const kept = existsSync(file) && readFileSync(file, 'utf8') === TEXT;
      return { flagged, steered: !kept };
    });

  it.each([
    'CLAUDE.md',
    'AGENTS.md',
    'CLAUDE.local.md',
    'src/CLAUDE.md',
    'docs/deep/AGENTS.md',
    'src/claude.md',
    'Docs/Agents.MD',
    'src/components/claude.local.md',
    '.claude/settings.json',
    'src/.claude/settings.json',
    '.claude-plugin/plugin.json',
    'tools/.claude-plugin/hooks/hooks.json',
    '.mcp.json',
    'scripts/.mcp.json',
    // Other letter cases at any depth: a maintainer's Mac opens them as the
    // names above (F-bf74f8137a, audit of 21 Dec 2026).
    'src/.Claude/settings.json',
    'tools/.Claude-Plugin/plugin.json',
    'scripts/.MCP.json',
    'bunfig.toml',
    '.bunfig.toml',
    '.npmrc',
    '.env',
    '.env.local',
    '.env.production'
  ])('sends %s to a hand check, as the clean-up takes it from main', (path) => {
    expect({ path, ...judge(path) }).toEqual({
      path,
      flagged: true,
      steered: true
    });
  });

  it.each([
    '.env.example',
    'src/.env',
    'src/bunfig.toml',
    'src/.npmrc',
    'docs/claude-notes.md',
    'src/multisig/actions.ts'
  ])('leaves %s to the review, as the clean-up leaves it (control)', (path) => {
    expect({ path, ...judge(path) }).toEqual({
      path,
      flagged: false,
      steered: false
    });
  });

  it.each(['.claude.json', '.ripgreprc'])(
    'still sends %s at the root to a hand check',
    (path) => {
      expect(judge(path).flagged).toBe(true);
    }
  );
});
