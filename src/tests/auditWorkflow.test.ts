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
import { stepEnv } from '__audit__/dec05/ops/lib/reviewStep';
import {
  BOT,
  field,
  job as jobOf,
  permissionsOf,
  posts,
  readWorkflow,
  REPO,
  RUN,
  runReport
} from './lib/scheduledWorkflow';

// AUDIT_WORKFLOW=<file> runs these tests against another copy of the workflow.
const audit = readWorkflow('audit.yml', process.env.AUDIT_WORKFLOW);

const STEP = 'Open an issue, or comment on the open one';
const TITLE = 'The daily dependency audit fails';

const job = (name: string) => jobOf(audit, name);
const report = (
  issues: Parameters<typeof runReport>[2],
  env: Record<string, string> = {}
) => runReport(audit, STEP, issues, env);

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
