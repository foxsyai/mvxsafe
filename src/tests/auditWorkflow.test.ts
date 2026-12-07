/**
 * @jest-environment node
 */
// The daily dependency audit (audit.yml) says in an issue when it fails. A red
// scheduled run alone reached no one for sure: GitHub mails it only to whoever
// last changed the schedule. The issue is opened, or commented on when one is
// already open, by a job of its own. That job holds the only write permission
// in the workflow, checks nothing out and runs no code from the repository.
// Each test runs the real step against a stand-in gh, or reads the workflow's
// own text; every folder made here is removed again.
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import {
  root,
  runStep,
  stepEnv,
  withFolder
} from '__audit__/dec05/ops/lib/reviewStep';

// AUDIT_WORKFLOW=<file> runs these tests against another copy of the workflow.
const audit = readFileSync(
  process.env.AUDIT_WORKFLOW ?? join(root, '.github', 'workflows', 'audit.yml'),
  'utf8'
);

const STEP = 'Open an issue, or comment on the open one';
const TITLE = 'The daily dependency audit fails';
const BOT = 'github-actions[bot]';
const REPO = 'owner/repo';
const RUN = 'https://github.com/owner/repo/actions/runs/42';

// The lines of a job, from its key up to the next job or top-level key.
const job = (name: string): string => {
  const lines = audit.split('\n');
  const start = lines.indexOf(`  ${name}:`);
  if (start < 0) {
    throw new Error(`the workflow has no job "${name}"`);
  }
  const out = [lines[start]];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^ {0,2}\S/.test(lines[i])) {
      break;
    }
    out.push(lines[i]);
  }
  return out.join('\n');
};

// The `permissions:` block of a job, one `scope: access` per entry.
const permissionsOf = (text: string): string[] => {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^\s+permissions:\s*$/.test(l));
  if (at < 0) {
    return [];
  }
  const indent = lines[at].search(/\S/);
  const out: string[] = [];
  for (let i = at + 1; i < lines.length; i++) {
    if (lines[i].trim() && lines[i].search(/\S/) <= indent) {
      break;
    }
    if (lines[i].trim() && !lines[i].trim().startsWith('#')) {
      out.push(lines[i].trim());
    }
  }
  return out;
};

// A stand-in gh: it keeps the arguments of every call (one file per call, each
// argument ended by a NUL), answers the issue list from issues.json through jq
// as `gh api --jq` does, and answers a POST with {} (or refuses it when told to).
const STAND_IN = `#!/usr/bin/env bash
shopt -s nullglob
calls=("$CALLS"/*)
printf '%s\\0' "$@" > "$CALLS/$(printf %03d \${#calls[@]})"
if [[ " $* " == *" -X POST "* ]]; then
  [[ -n "$REFUSE" ]] && { echo 'HTTP 403: Resource not accessible by integration' >&2; exit 1; }
  echo '{}'
  exit 0
fi
filter=
while (($#)); do
  [[ $1 == --jq ]] && filter=$2
  shift
done
jq -r "$filter" "$ISSUES"
`;

type Issue = {
  number: number;
  title: string;
  user: { login: string };
  pull_request?: { url: string };
};

const report = (issues: Issue[], extra: Record<string, string> = {}) =>
  withFolder((dir) => {
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'bin', 'gh'), STAND_IN);
    chmodSync(join(dir, 'bin', 'gh'), 0o755);
    writeFileSync(join(dir, 'issues.json'), JSON.stringify(issues));
    mkdirSync(join(dir, 'calls'));
    const run = runStep(
      STEP,
      dir,
      {
        PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
        CALLS: join(dir, 'calls'),
        ISSUES: join(dir, 'issues.json'),
        GH_TOKEN: 'the-run-token',
        GH_REPO: REPO,
        RUN_URL: RUN,
        ...extra
      },
      audit
    );
    const calls = readdirSync(join(dir, 'calls'))
      .sort()
      .map((f) =>
        readFileSync(join(dir, 'calls', f), 'utf8')
          .split('\0')
          .slice(0, -1)
      );
    return { ...run, calls };
  });

const field = (call: string[], name: string) =>
  call.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);

const posts = (calls: string[][]) =>
  calls.filter((c) => c.join(' ').includes('-X POST'));

describe('when the dependency audit fails, an issue says so', () => {
  it('opens an issue that links to the failed run when none is open', () => {
    const { status, output, calls } = report([]);
    expect({ status, output }).toEqual({
      status: 0,
      output: expect.anything()
    });
    const sent = posts(calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`repos/${REPO}/issues`);
    expect(field(sent[0], 'title')).toBe(TITLE);
    expect(field(sent[0], 'body')).toContain(RUN);
  });

  it('comments on the issue it opened before, instead of opening another', () => {
    const { status, calls } = report([
      { number: 7, title: TITLE, user: { login: BOT } }
    ]);
    expect(status).toBe(0);
    const sent = posts(calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`repos/${REPO}/issues/7/comments`);
    expect(field(sent[0], 'title')).toBeUndefined();
    expect(field(sent[0], 'body')).toContain(RUN);
  });

  it('comments once, on the first of its open issues, when there are two', () => {
    const { status, calls } = report([
      { number: 9, title: TITLE, user: { login: BOT } },
      { number: 7, title: TITLE, user: { login: BOT } }
    ]);
    expect(status).toBe(0);
    const sent = posts(calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`repos/${REPO}/issues/9/comments`);
  });

  it('does not take an issue or a pull request with the same title that is not its own issue', () => {
    const { status, calls } = report([
      { number: 3, title: TITLE, user: { login: 'someone' } },
      {
        number: 4,
        title: TITLE,
        user: { login: BOT },
        pull_request: { url: 'https://example.invalid/pulls/4' }
      },
      { number: 5, title: 'Another title', user: { login: BOT } }
    ]);
    expect(status).toBe(0);
    const sent = posts(calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`repos/${REPO}/issues`);
    expect(field(sent[0], 'title')).toBe(TITLE);
  });

  it('looks through every page of the open issues only', () => {
    const { calls } = report([]);
    const list = calls.find((c) => !c.includes('POST'));
    expect(list).toContain('--paginate');
    expect(list?.find((a) => a.startsWith(`repos/${REPO}/issues?`))).toMatch(
      /[?&]state=open(&|$)/
    );
  });

  it('fails, so the run shows it, when GitHub refuses the issue', () => {
    const { status, output } = report([], { REFUSE: '1' });
    expect(status).not.toBe(0);
    expect(output).toContain('HTTP 403');
  });
});

describe('the job that reports', () => {
  it('runs after the audit, and only when it failed', () => {
    expect(job('report')).toMatch(/^ {4}needs: audit$/m);
    expect(job('report')).toMatch(/^ {4}if: failure\(\)$/m);
  });

  it('holds the only write permission, to issues, and the audit job only reads', () => {
    expect(audit).toMatch(/^permissions: \{\}$/m);
    expect(permissionsOf(job('report'))).toEqual(['issues: write']);
    expect(permissionsOf(job('audit'))).toEqual(['contents: read']);
    const writes = audit
      .split('\n')
      .filter((l) => /:\s*write\b/.test(l) && !l.trim().startsWith('#'));
    expect(writes).toEqual(['      issues: write']);
  });

  it('checks nothing out and runs no action', () => {
    expect(job('report')).not.toMatch(/^\s+(- )?uses:/m);
  });

  it("uses the run's own token and no secret", () => {
    expect(stepEnv(STEP, audit)).toEqual({
      GH_TOKEN: '${{ github.token }}',
      GH_REPO: '${{ github.repository }}',
      RUN_URL:
        '${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}'
    });
    expect(audit).not.toMatch(/secrets\./);
  });
});
