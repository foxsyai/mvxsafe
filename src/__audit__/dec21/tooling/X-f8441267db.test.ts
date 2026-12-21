/**
 * @jest-environment node
 */
// X-f8441267db: the review tokens are repository secrets, which a workflow on
// any branch can read.
//
// The review workflow's setup tells a maintainer to set CLAUDE_CODE_OAUTH_TOKEN
// (and the backup token, or ANTHROPIC_API_KEY) with `gh secret set ... --repo`,
// and the job claude-review names no environment. GitHub hands repository
// secrets to a workflow on any branch of the repository, so anyone who can
// push a branch can push a workflow of their own that reads the tokens; the
// label, the configuration from main and the gate guard only this workflow.
// The checks App's key is guarded against exactly that path: it is a secret of
// the environment "checks", which only main may use.
//
// Correct behaviour: the review tokens live in an environment that only main
// may use, as the App's key does. Moving the secrets is a setting outside the
// repository (see the setup comment of the workflow); in the repository, the
// job names that environment, and the setup and the error message say to set
// the tokens there.
//
// The test reads the workflow's own text.
import { workflow } from '__audit__/dec05/ops/lib/reviewStep';

// The lines of one job, up to the next job.
const job = (name: string): string => {
  const lines = workflow.split('\n');
  const start = lines.indexOf(`  ${name}:`);
  if (start < 0) {
    throw new Error(`the workflow has no job ${name}`);
  }
  const next = lines.findIndex((l, at) => at > start && /^ {2}\S/.test(l));
  return lines.slice(start, next < 0 ? undefined : next).join('\n');
};

describe('X-f8441267db: the review tokens come from an environment only main may use', () => {
  it('keeps the App key in the environment "checks" (control)', () => {
    expect(job('report')).toMatch(/^ {4}environment: checks$/m);
  });

  it('runs the review job in the environment "review"', () => {
    const review = job('claude-review');
    expect(review).toContain('secrets.CLAUDE_CODE_OAUTH_TOKEN');
    expect(review).toMatch(/^ {4}environment: review$/m);
  });

  it('tells a maintainer to set the tokens in that environment, not in the repository', () => {
    const setups = workflow.match(
      /gh secret set CLAUDE_CODE_OAUTH_TOKEN[^\n]*/g
    );
    expect(setups?.length).toBeGreaterThan(0);
    for (const setup of setups ?? []) {
      expect(setup).toContain('--env review');
    }
  });
});
