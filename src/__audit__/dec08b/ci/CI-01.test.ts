/**
 * @jest-environment node
 */
// CI-01: what the review takes "from main" is taken from the first parent of
// GitHub's test merge, and no step checks that this parent is main.
//
// The review checks out refs/pull/<n>/merge and reads three things from its
// first parent, HEAD^1: the workspace gate, which decides what the reviewer's
// tools may do ("Workspace gate from main"), the script that records the
// verdict ("Verdict script from main") and AGENTS.md, the guidance the reviewer
// follows ("Claude Code configuration from main"). GitHub computes that merge
// in the background. For a while after main moves it is still the merge onto
// the main before, and for a pull request in conflict with the new main it
// stays that merge for as long as the conflict lasts. A label starts the
// review at once, and the step "The code reviewed is the head that gets the
// result" looks only at the second parent.
//
// So a correction to the gate, to the verdict script or to the guidance that
// is merged into main does not reach a review that starts on such a merge: it
// runs under the files the correction replaced, next to the review token, and
// the pull request under review is written by someone else.
//
// Correct behaviour: the review takes these three from main as it is when the
// review starts, or it refuses to start (the maintainer adds the label again
// once GitHub has caught up or the conflict is gone). Under
// pull_request_target the runner gives main's commit as GITHUB_SHA, and the
// checkout fetches origin/main too.
//
// The test builds a repository as GitHub leaves it in each case, checks the
// merge ref out as actions/checkout does, and runs every step that has a
// script between that checkout and the download of the Claude Code CLI, in
// order, as the workflow writes them: a step a correction adds is run too.
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { withFolder, workflow } from '__audit__/dec05/ops/lib/reviewStep';
import {
  hasScript,
  labelEvent,
  runWritten,
  stepsAfterCheckout
} from './lib/reviewRun';

const CLI = 'Claude Code CLI, pinned by hash';
const BEFORE = 'the main before';
const NOW = 'main as it is now';
const REFUSED = 'nothing: the review was refused';
const FROM_MAIN = `gate: ${NOW}; verdict script: ${NOW}; AGENTS.md: ${NOW}`;

// What main carries in the places the review reads, in the state named.
const mainFiles = (state: string): Record<string, string> => ({
  '.github/scripts/review-verdict.sh': `#!/usr/bin/env bash\n# the verdict script of ${state}\n`,
  '.github/workflows/ci.yml': 'name: CI\n',
  'AGENTS.md': `# Guidance for agents, of ${state}\n`,
  'CLAUDE.md': '@AGENTS.md\n',
  // A stand-in for the workspace gate: `settings` names the gate that ran.
  'scripts/ci/review_gate.py': [
    `# the workspace gate of ${state}`,
    'import sys',
    "if sys.argv[1:2] == ['settings']:",
    `    print('{"gate": "${state}"}')`,
    ''
  ].join('\n'),
  'src/multisig/actions.ts': 'export const fee = 1;\n'
});

const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();

const put = (dir: string, files: Record<string, string>) =>
  Object.entries(files).forEach(([path, text]) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  });

const stateOf = (file: string) => {
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  return [BEFORE, NOW].find((state) => text.includes(state)) ?? 'neither';
};

// The review of pull request 7, up to the point where the reviewer would
// start. `mainMoved`: main got a new commit, which corrects the gate, the
// verdict script and the guidance, after GitHub made the test merge.
const review = (mainMoved: boolean) =>
  withFolder((dir) => {
    const [upstream, work, temp, tools] = [
      'upstream',
      'work',
      'temp',
      'tools'
    ].map((name) => join(dir, name));
    [upstream, work, temp, tools].forEach((d) => mkdirSync(d));

    // The repository on GitHub: main, the pull request's head and the test
    // merge of the two, under the refs GitHub keeps for a pull request.
    git(upstream, 'init', '-q', '-b', 'main');
    git(upstream, 'config', 'user.email', 'proof@example.invalid');
    git(upstream, 'config', 'user.name', 'proof');
    put(upstream, mainFiles(mainMoved ? BEFORE : NOW));
    git(upstream, 'add', '-A', '-f');
    git(upstream, 'commit', '-q', '-m', 'main');
    git(upstream, 'checkout', '-q', '-b', 'pull-request');
    put(upstream, { 'src/multisig/actions.ts': 'export const fee = 2;\n' });
    git(upstream, 'commit', '-q', '-a', '-m', 'the pull request');
    const head = git(upstream, 'rev-parse', 'HEAD');
    git(upstream, 'checkout', '-q', '--detach', 'main');
    git(upstream, 'merge', '-q', '--no-ff', '-m', 'the test merge', head);
    git(upstream, 'update-ref', 'refs/pull/7/merge', 'HEAD');
    git(upstream, 'update-ref', 'refs/pull/7/head', head);
    git(upstream, 'checkout', '-q', 'main');
    // The head lives in a fork: this repository has no branch for it.
    git(upstream, 'branch', '-q', '-D', 'pull-request');
    const mergedOnto = git(upstream, 'rev-parse', 'main');
    if (mainMoved) {
      put(upstream, mainFiles(NOW));
      git(upstream, 'commit', '-q', '-a', '-m', 'main moves');
    }
    const main = git(upstream, 'rev-parse', 'main');

    // The runner's checkout, as actions/checkout makes it for this job: all
    // branches and the merge ref, HEAD detached on the merge.
    git(work, 'init', '-q', '-b', 'master');
    git(work, 'remote', 'add', 'origin', upstream);
    git(
      work,
      'fetch',
      '-q',
      '--no-tags',
      'origin',
      '+refs/heads/*:refs/remotes/origin/*',
      '+refs/pull/7/merge:refs/remotes/pull/7/merge'
    );
    git(work, 'checkout', '-q', '--force', 'refs/remotes/pull/7/merge');

    // No gh on the path answers: the discussion cannot be read, which the
    // diff step notes and goes on.
    writeFileSync(join(tools, 'gh'), '#!/usr/bin/env bash\nexit 1\n');
    chmodSync(join(tools, 'gh'), 0o755);

    const facts = labelEvent({
      // GitHub's record of the base lags like the merge does.
      'github.event.pull_request.base.sha': mergedOnto,
      'github.event.pull_request.head.sha': head,
      'github.sha': main,
      'github.workspace': work,
      'runner.temp': temp
    });
    const runner = {
      GITHUB_BASE_REF: 'main',
      GITHUB_ENV: join(temp, 'github-env'),
      GITHUB_EVENT_NAME: 'pull_request_target',
      GITHUB_OUTPUT: join(temp, 'github-output'),
      GITHUB_REF: 'refs/heads/main',
      GITHUB_REF_NAME: 'main',
      GITHUB_REPOSITORY: 'example/repository',
      // Under pull_request_target: the last commit of the base branch.
      GITHUB_SHA: main,
      GITHUB_STEP_SUMMARY: join(temp, 'github-summary'),
      GITHUB_WORKSPACE: work,
      PATH: `${tools}:${process.env.PATH}`,
      RUNNER_TEMP: temp
    };

    const ran: string[] = [];
    const refusal = stepsAfterCheckout(CLI, workflow)
      .filter((name) => hasScript(name, workflow))
      .find((name) => {
        ran.push(name);
        return runWritten(name, work, facts, runner, workflow).status !== 0;
      });
    return {
      ran,
      // Which main the checkout stands on, and whose head it merges.
      mergeIsOnto: git(work, 'rev-parse', 'HEAD^1') === main ? NOW : BEFORE,
      mergesTheHead: git(work, 'rev-parse', 'HEAD^2') === head,
      fetchedMain: git(work, 'rev-parse', 'origin/main') === main,
      // What the reviewer would run under: the settings the gate wrote, the
      // verdict script and the guidance in the working directory.
      taken: refusal
        ? REFUSED
        : [
            `gate: ${stateOf(join(temp, 'review-settings.json'))}`,
            `verdict script: ${stateOf(join(temp, 'review-verdict.sh'))}`,
            `AGENTS.md: ${stateOf(join(work, 'AGENTS.md'))}`
          ].join('; ')
    };
  });

describe('CI-01: what the review takes from main is main as it is now', () => {
  it('says that the gate, the verdict script and the guidance come from main (control)', () => {
    expect(workflow).toContain('- name: Workspace gate from main');
    expect(workflow).toContain('- name: Verdict script from main');
    expect(workflow).toContain('- name: Claude Code configuration from main');
  });

  it('takes them from main when the test merge is onto main (control)', () => {
    const fresh = review(false);
    expect(fresh.ran).toEqual(
      expect.arrayContaining([
        'The code reviewed is the head that gets the result',
        'A change to the CI or the review is checked by hand',
        'Claude Code configuration from main',
        'Verdict script from main',
        'Write the diff for the reviewer',
        'Workspace gate from main'
      ])
    );
    expect(fresh).toMatchObject({
      mergeIsOnto: NOW,
      mergesTheHead: true,
      fetchedMain: true,
      taken: FROM_MAIN
    });
  });

  it('does not take them from the main before, when main has moved since GitHub made the test merge', () => {
    const stale = review(true);
    // The case is the one described: the merge of this head, onto the main
    // before, while the runner knows main as it is now.
    expect(stale).toMatchObject({
      mergeIsOnto: BEFORE,
      mergesTheHead: true,
      fetchedMain: true
    });
    // Today: "gate: the main before; verdict script: the main before;
    // AGENTS.md: the main before".
    expect([REFUSED, FROM_MAIN]).toContain(stale.taken);
  });
});
