/**
 * @jest-environment node
 */
// FIN-OPS-08: the result of CI can never reach a pull request from a fork.
//
// report-ci.yml posts the required status "mvxsafe/ci" after CI ends. Before
// it does, its step "The run belongs to a pull request into main" makes sure
// the run was one of a pull request into main. For a head in this repository
// GitHub names the pull request in the event. For a head in a fork it names
// none, and the step asks GitHub instead:
//
//     gh api "repos/$GITHUB_REPOSITORY/commits/$SHA/pulls"
//
// and wants one open pull request into main with exactly that head. GitHub
// answers that question, asked of the base repository, with an EMPTY list when
// the head commit lives in a fork (measured on 5 Dec 2026 on ten open fork
// pull requests of three public repositories; the same question answers 1 for
// a head in the same repository). So the step fails for every fork, the job
// stops before "Post mvxsafe/ci", and the status main requires is never
// posted, green or red. No pull request from a fork can then be merged except
// with the admin bypass, which also skips every other rule.
//
// Until this audit no pull request from a fork had run this path.
//
// Fixed on 6 Dec 2026: the step lists the open pull requests into main and
// wants one with this head from this fork. A pull request from a real fork
// is still the last word.
//
// The test runs the real step with a stand-in for `gh` that answers as GitHub
// does (from a file, through jq, no network), with the step's own env block
// resolved from the event GitHub sends.
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reportWorkflow, runStep, stepEnv, withFolder } from './lib/reviewStep';

const STEP = 'The run belongs to a pull request into main';
const BASE = 'example/repository';
const FORK = 'contributor/repository';

type Pull = {
  number: number;
  state: string;
  base: { ref: string; repo: { full_name: string } };
  head: {
    sha: string;
    ref: string;
    repo: { full_name: string };
    user: { login: string };
  };
};

const pull = (
  number: number,
  repo: string,
  branch: string,
  sha: string,
  base: string
): Pull => ({
  number,
  state: 'open',
  base: { ref: base, repo: { full_name: BASE } },
  head: {
    sha,
    ref: branch,
    repo: { full_name: repo },
    user: { login: repo.split('/')[0] }
  }
});

const FROM_FORK = 'f'.repeat(40);
const FROM_FORK_ELSEWHERE = 'e'.repeat(40);
const SAME_REPOSITORY = 'a'.repeat(40);

// The open pull requests of the repository.
const pulls: Pull[] = [
  pull(7, FORK, 'fix-typo', FROM_FORK, 'main'),
  pull(8, BASE, 'feature', SAME_REPOSITORY, 'main'),
  pull(9, FORK, 'experiment', FROM_FORK_ELSEWHERE, 'release')
];

// A stand-in for `gh api <path> [--paginate] [--jq <filter>]`, read-only.
//   repos/<base>/commits/<sha>/pulls   only pull requests whose head is in the
//                                      base repository (what GitHub answers)
//   repos/<fork>/commits/<sha>/pulls   the pull requests with that head there
//   repos/<base>/pulls?state&base&head the list, filtered as GitHub filters it
//   repos/<base>/pulls/<number>        one pull request
const fakeGh = `#!/usr/bin/env bash
set -euo pipefail
[[ "\${1:-}" == api ]] || { echo "the stand-in for gh knows only: gh api" >&2; exit 1; }
shift
path=""; filter="."
while (( $# )); do
  case "$1" in
    --jq|-q) filter="$2"; shift 2 ;;
    --paginate|--slurp) shift ;;
    -H|--header) shift 2 ;;
    -X|--method) [[ "$2" == GET ]] || { echo "the stand-in for gh is read-only" >&2; exit 1; }; shift 2 ;;
    -*) echo "the stand-in for gh does not know the option $1" >&2; exit 1 ;;
    *) path="$1"; shift ;;
  esac
done
path="\${path#/}"; query=""
if [[ "$path" == *\\?* ]]; then query="\${path#*\\?}"; path="\${path%%\\?*}"; fi
param() { tr '&' '\\n' <<<"$query" | sed -n "s/^$1=//p" | head -1; }
all="$GH_ANSWERS/pulls.json"
if [[ "$path" =~ ^repos/([^/]+/[^/]+)/commits/([0-9a-f]+)/pulls$ ]]; then
  answer=$(jq -c --arg repo "\${BASH_REMATCH[1]}" --arg sha "\${BASH_REMATCH[2]}" \\
    '[.[] | select(.head.sha == $sha and .head.repo.full_name == $repo)]' "$all")
elif [[ "$path" == "repos/$GITHUB_REPOSITORY/pulls" ]]; then
  state=$(param state); base=$(param base); head=$(param head)
  answer=$(jq -c --arg state "\${state:-open}" --arg base "$base" --arg head "$head" \\
    '[.[] | select(($state == "all" or .state == $state) and ($base == "" or .base.ref == $base)
       and ($head == "" or (.head.user.login + ":" + .head.ref) == $head))]' "$all")
elif [[ "$path" =~ ^repos/$GITHUB_REPOSITORY/pulls/([0-9]+)$ ]]; then
  answer=$(jq -c --argjson n "\${BASH_REMATCH[1]}" '.[] | select(.number == $n)' "$all")
else
  echo "the stand-in for gh does not know: $path" >&2; exit 1
fi
jq -r "$filter" <<<"$answer"
`;

// The event of a finished CI run, as GitHub sends it.
const runOf = (sha: string, repo: string, branch: string) => ({
  workflow_run: {
    conclusion: 'success',
    event: 'pull_request',
    head_branch: branch,
    head_sha: sha,
    head_repository: {
      full_name: repo,
      name: repo.split('/')[1],
      owner: { login: repo.split('/')[0] }
    },
    path: '.github/workflows/ci.yml',
    // GitHub names the pull request only when the head is in this repository.
    pull_requests: pulls
      .filter((p) => p.head.sha === sha && repo === BASE)
      .map((p) => ({ number: p.number, base: { ref: p.base.ref } }))
  },
  repository: { full_name: BASE, name: BASE.split('/')[1] }
});

type Json = Record<string, unknown> | unknown[] | string | number | undefined;

// `a.b.*.c` in the event: `*` maps over a list.
const dig = (value: Json, path: string[]): Json => {
  if (!path.length || value === undefined) {
    return value;
  }
  const [key, ...rest] = path;
  if (key === '*') {
    return (value as unknown[]).map((v) => dig(v as Json, rest));
  }
  return dig((value as Record<string, Json>)[key], rest);
};

// The few expressions a step's env uses: the token, a field of the event, and
// join(<fields>, '<separator>').
const resolve = (expression: string, event: Json): string => {
  const inner = /^\$\{\{\s*(.*?)\s*\}\}$/.exec(expression)?.[1];
  if (inner === undefined) {
    return expression;
  }
  if (inner === 'github.token') {
    return 'none';
  }
  const field = /^github\.event\.([\w.*]+)$/.exec(inner);
  if (field) {
    return String(dig(event, field[1].split('.')) ?? '');
  }
  const joined = /^join\(github\.event\.([\w.*]+),\s*'([^']*)'\)$/.exec(inner);
  if (joined) {
    return (dig(event, joined[1].split('.')) as string[]).join(joined[2]);
  }
  throw new Error(`this proof cannot resolve the expression: ${expression}`);
};

const belongs = (sha: string, repo: string, branch: string) =>
  withFolder((tools) => {
    writeFileSync(join(tools, 'gh'), fakeGh);
    chmodSync(join(tools, 'gh'), 0o755);
    writeFileSync(join(tools, 'pulls.json'), JSON.stringify(pulls));
    const event = runOf(sha, repo, branch);
    const env = Object.fromEntries(
      Object.entries(stepEnv(STEP, reportWorkflow)).map(([name, value]) => [
        name,
        resolve(value, event)
      ])
    );
    return runStep(
      STEP,
      tools,
      {
        ...env,
        GH_ANSWERS: tools,
        GITHUB_REPOSITORY: BASE,
        PATH: `${tools}:${process.env.PATH}`
      },
      reportWorkflow
    );
  });

describe('FIN-OPS-08: the CI result of a pull request from a fork is reported', () => {
  it('reads the step and its env from the workflow (control)', () => {
    expect(Object.keys(stepEnv(STEP, reportWorkflow))).toEqual(
      expect.arrayContaining(['GH_TOKEN', 'SHA'])
    );
    expect(reportWorkflow).toContain('- name: Post mvxsafe/ci');
  });

  it('accepts the run of a pull request into main from this repository (control)', () => {
    expect(belongs(SAME_REPOSITORY, BASE, 'feature')).toEqual({
      status: 0,
      output: ''
    });
  });

  it('refuses a head from a fork that no open pull request into main has (control)', () => {
    for (const sha of [FROM_FORK_ELSEWHERE, 'd'.repeat(40)]) {
      const run = belongs(sha, FORK, 'experiment');
      expect(run.output).toContain('::error::');
      expect(run.status).toBe(1);
    }
  });

  it('accepts the run of a pull request into main from a fork', () => {
    // Today: "::error::no open pull request into main has this head", exit 1,
    // and "Post mvxsafe/ci" never runs.
    expect(belongs(FROM_FORK, FORK, 'fix-typo')).toEqual({
      status: 0,
      output: ''
    });
  });
});
