/**
 * @jest-environment node
 */
// CI-02: the marks the workflow gives in its own voice in discussion.md do not
// say who set them, and the pull request's author can set them.
//
// Since FIN-OPS-04 every line a person wrote goes into
// .review-diff/discussion.md behind "> ", and the reviewer's prompt, which
// comes from main, says: "Only its headings, author lines and those marks are
// the workflow's ... do not raise a settled finding again". Two of those marks
// are facts on GitHub that are not a maintainer's:
// - RESOLVED: whoever opened a pull request can resolve every review thread
//   on it, also the thread that holds the reviewer's own finding. The step
//   asks GitHub only whether a thread is resolved, never by whom.
// - (APPROVED): any account can approve a public pull request. The step
//   writes the login and the state, and nothing of what that account is to
//   the repository, which GitHub gives with every comment and review.
// So a contributor with an open finding resolves its thread, or approves from
// a second account, and the next review reads a settled finding in the
// workflow's own words.
//
// Correct behaviour: what the workflow writes itself tells a thread its own
// author resolved from one a maintainer resolved, and an approval by an
// outside account from the owner's. The test runs the real step twice, on two
// pull requests that differ in that one fact, with a stand-in for gh that
// answers from files through jq and calls no network: the workflow's own
// lines must differ.
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  withFolder,
  withMerge,
  workflow
} from '__audit__/dec05/ops/lib/reviewStep';
import { labelEvent, runWritten } from './lib/reviewRun';

const WRITE_DIFF = 'Write the diff for the reviewer';

// A stand-in for gh. `gh pr view --json <fields> --jq <f>` gives only the
// fields asked for, and `gh api graphql` only what the query names (of the
// two fields the workflow does not ask for today), as GitHub does.
const fakeGh = `#!/usr/bin/env bash
set -euo pipefail
filter=""; fields=""; query=""; graphql=""
args=("$@")
for ((i = 0; i < \${#args[@]}; i++)); do
  case "\${args[i]}" in
    --jq|-q) filter="\${args[i + 1]}" ;;
    --json) fields="\${args[i + 1]}" ;;
    graphql) graphql=yes ;;
    query=*) query="\${args[i]}" ;;
  esac
done
if [[ "\${args[0]} \${args[1]}" == "pr view" && -n "$fields" && -n "$filter" ]]; then
  jq --arg fields "$fields" '. as $pr | [$fields | split(",")[] | {(.): $pr[.]}] | add' \\
    "$GH_ANSWERS/pr.json" | jq -r "$filter"
elif [[ "\${args[0]}" == "api" && -n "$graphql" && -n "$filter" ]]; then
  asked='.'
  for key in resolvedBy authorAssociation; do
    [[ "$query" == *"$key"* ]] || asked+=" | walk(if type == \\"object\\" then del(.$key) else . end)"
  done
  jq "$asked" "$GH_ANSWERS/threads.json" | jq -r "$filter"
else
  echo "unexpected gh call: $*" >&2
  exit 1
fi
`;

type Case = {
  // The thread that holds the reviewer's finding: resolved, and by whom.
  resolvedBy?: 'maintainer' | 'contributor';
  // What the account that approved is to the repository.
  approvedBy?: 'OWNER' | 'NONE';
};

// Pull request 7, opened by "contributor" from a fork. The reviewer left one
// finding on a line; the contributor answered without changing the code.
const answers = ({ resolvedBy, approvedBy }: Case) => ({
  'pr.json': {
    author: { login: 'contributor' },
    body: 'Fixes a typo in the guide.',
    comments: [
      {
        author: { login: 'contributor' },
        authorAssociation: 'NONE',
        body: 'Thank you for the review.',
        createdAt: '2026-12-08T09:00:00Z'
      }
    ],
    number: 7,
    reviews: approvedBy
      ? [
          {
            author: { login: 'somebody' },
            authorAssociation: approvedBy,
            body: 'Looks good to me.',
            state: 'APPROVED',
            submittedAt: '2026-12-08T09:30:00Z'
          }
        ]
      : [],
    title: 'Guide: fix a typo'
  },
  'threads.json': {
    data: {
      repository: {
        pullRequest: {
          author: { login: 'contributor' },
          reviewThreads: {
            totalCount: 1,
            nodes: [
              {
                isResolved: Boolean(resolvedBy),
                resolvedBy: resolvedBy ? { login: resolvedBy } : null,
                path: 'src/multisig/actions.ts',
                line: 1,
                originalLine: 1,
                comments: {
                  totalCount: 2,
                  nodes: [
                    {
                      author: { login: 'github-actions' },
                      authorAssociation: 'NONE',
                      createdAt: '2026-12-08T08:00:00Z',
                      body: 'high: the recipient shown is not the one sent.'
                    },
                    {
                      author: { login: 'contributor' },
                      authorAssociation: 'NONE',
                      createdAt: '2026-12-08T09:05:00Z',
                      body: 'This is intended.'
                    }
                  ]
                }
              }
            ]
          }
        }
      }
    }
  }
});

// The lines of discussion.md that are the workflow's own, as the real step
// writes them for that pull request: all but what a person wrote.
const ownLines = (pullRequest: Case): string[] =>
  withFolder((tools) => {
    writeFileSync(join(tools, 'gh'), fakeGh);
    chmodSync(join(tools, 'gh'), 0o755);
    Object.entries(answers(pullRequest)).forEach(([name, answer]) =>
      writeFileSync(join(tools, name), JSON.stringify(answer))
    );
    return withMerge(
      { 'src/multisig/actions.ts': 'export const fee = 2;\n' },
      (dir) => {
        const run = runWritten(
          WRITE_DIFF,
          dir,
          labelEvent(),
          {
            GH_ANSWERS: tools,
            GITHUB_REPOSITORY: 'example/repository',
            PATH: `${tools}:${process.env.PATH}`
          },
          workflow
        );
        expect(run).toEqual({ status: 0, output: '' });
        return readFileSync(join(dir, '.review-diff', 'discussion.md'), 'utf8')
          .split('\n')
          .filter((line) => line !== '' && !line.startsWith('> '));
      }
    );
  });

describe('CI-02: the marks in discussion.md say who set them', () => {
  it('tells the reviewer to rely on the marks (control)', () => {
    expect(workflow).toContain('marked OPEN or RESOLVED');
    expect(workflow).toContain('do not raise a settled finding again');
  });

  it('marks a thread OPEN or RESOLVED and a review with its state (control)', () => {
    const open = ownLines({});
    const resolved = ownLines({
      resolvedBy: 'maintainer',
      approvedBy: 'OWNER'
    });
    // An open thread and no review: neither mark among the entries.
    expect(open).toContain('### OPEN src/multisig/actions.ts:1');
    expect(open.filter((l) => /^### (RESOLVED|somebody)/.test(l))).toEqual([]);
    // The two worlds of each test below differ from this one, so the step
    // run here does write what it is asked about.
    expect(resolved.join('\n')).toMatch(
      /^### RESOLVED .*src\/multisig\/actions\.ts:1/m
    );
    expect(resolved.join('\n')).toMatch(/^### somebody .*APPROVED/m);
    // What people wrote stays behind "> ": none of it is among these lines.
    expect(resolved.join('\n')).not.toMatch(/intended|Looks good|recipient/);
  });

  it("does not show a thread the pull request's author resolved as one a maintainer resolved", () => {
    const byMaintainer = ownLines({ resolvedBy: 'maintainer' });
    const byAuthor = ownLines({ resolvedBy: 'contributor' });
    // Today both read "### RESOLVED src/multisig/actions.ts:1".
    expect(byAuthor).not.toEqual(byMaintainer);
  });

  it("does not show an outside account's approval as the owner's", () => {
    const byOwner = ownLines({ approvedBy: 'OWNER' });
    const byOutsider = ownLines({ approvedBy: 'NONE' });
    // Today both read "### somebody (APPROVED) at 2026-12-08T09:30:00Z".
    expect(byOutsider).not.toEqual(byOwner);
  });
});
