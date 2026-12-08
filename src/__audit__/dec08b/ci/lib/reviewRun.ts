// What the proofs of the audit of 8 Dec 2026 (area ci) share: steps of the
// review workflow run as they are written, with the `${{ ... }}` expressions a
// runner fills in filled in from a table. Nothing here calls the network, and
// every folder comes from withFolder of the lib below, which removes it.
import {
  runStep,
  stepEnv,
  stepScript
} from '__audit__/dec05/ops/lib/reviewStep';

export type Facts = Record<string, string>;

/**
 * What a runner knows when a maintainer labels pull request 7, which an
 * outside contributor opened from a fork. `more` adds what a proof builds
 * itself (commits, folders).
 */
export const labelEvent = (more: Facts = {}): Facts => ({
  'github.actor': 'maintainer',
  'github.base_ref': 'main',
  'github.event.pull_request.author_association': 'NONE',
  'github.event.pull_request.base.ref': 'main',
  'github.event.pull_request.head.repo.full_name': 'contributor/repository',
  'github.event.pull_request.number': '7',
  'github.event.pull_request.user.login': 'contributor',
  'github.event.repository.default_branch': 'main',
  'github.event.repository.full_name': 'example/repository',
  'github.event.repository.name': 'repository',
  'github.event.repository.owner.login': 'example',
  'github.event.sender.login': 'maintainer',
  'github.event_name': 'pull_request_target',
  'github.ref': 'refs/heads/main',
  'github.ref_name': 'main',
  'github.repository': 'example/repository',
  'github.repository_owner': 'example',
  'github.token': 'none',
  'github.triggering_actor': 'maintainer',
  'secrets.GITHUB_TOKEN': 'none',
  ...more
});

/** `${{ name }}` becomes its value for every name in `facts`; the rest stays. */
export const filledIn = (text: string, facts: Facts): string =>
  text.replace(
    /\$\{\{\s*([^{}]*?)\s*\}\}/g,
    (all, name: string) => facts[name] ?? all
  );

const indentOf = (line: string) => line.search(/\S/);

// The lines of the step with this name, up to the next step.
const linesOf = (name: string, text: string): string[] => {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(
    (l) => l.trim() !== '' && indentOf(l) <= indentOf(lines[start])
  );
  return rest.slice(0, end < 0 ? undefined : end);
};

/** Does the named step run a script of its own (not an action)? */
export const hasScript = (name: string, text: string): boolean =>
  linesOf(name, text).some((l) => /^\s+run:/.test(l));

/**
 * The named steps from the checkout of the merge ref up to (not with) the
 * step `until`, in the order the job runs them.
 */
export const stepsAfterCheckout = (until: string, text: string): string[] => {
  const lines = text.split('\n');
  const from = lines.findIndex((l) => l.includes('ref: refs/pull/'));
  const to = lines.findIndex((l) => l.trim() === `- name: ${until}`);
  if (from < 0 || to < from) {
    throw new Error(`no checkout of the merge ref before the step "${until}"`);
  }
  return lines.slice(from, to).flatMap((l) => {
    const name = /^\s+- name: (.+)$/.exec(l);
    return name ? [name[1].trim()] : [];
  });
};

/**
 * Runs the named step as a runner would: its own `env:` with the expressions
 * filled in, under what the runner itself sets (`runner`, which a step cannot
 * override). An expression the table does not know stops the proof: a step
 * half filled in would prove nothing.
 */
export const runWritten = (
  name: string,
  cwd: string,
  facts: Facts,
  runner: Record<string, string>,
  text: string
) => {
  const filled = filledIn(text, facts);
  const own = Object.fromEntries(
    Object.entries(stepEnv(name, filled)).map(([key, value]) => [
      key,
      value.replace(/^(['"])(.*)\1$/, '$2')
    ])
  );
  const left = /\$\{\{[^}]*\}\}/.exec(
    [stepScript(name, filled), ...Object.values(own)].join('\n')
  );
  if (left) {
    throw new Error(
      `this proof cannot fill in ${left[0]} of the step "${name}"`
    );
  }
  return runStep(name, cwd, { ...own, ...runner }, filled);
};
