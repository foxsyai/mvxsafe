// Helpers for the tests of the scheduled workflows (audit.yml and
// release-watch.yml): the lines of a job, its permissions, and a step run for
// real with stand-ins for the programs it calls (gh, openssl, curl) first on
// PATH. Nothing here calls the network, and every folder made here is removed
// again.
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { root, runStep, withFolder } from '__audit__/dec05/ops/lib/reviewStep';

/** A workflow under .github/workflows, or the copy that `override` names. */
export const readWorkflow = (file: string, override?: string) =>
  readFileSync(override ?? join(root, '.github', 'workflows', file), 'utf8');

/** The lines of a job, from its key up to the next job or top-level key. */
export const job = (text: string, name: string): string => {
  const lines = text.split('\n');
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

/** The `permissions:` block of a job, one `scope: access` per entry. */
export const permissionsOf = (text: string): string[] => {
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

/**
 * Runs the named step in a new folder with each stand-in (name -> script) on
 * PATH and each file (name -> content) in the folder, whose path is in
 * $HERE. Returns the exit status and the output.
 */
export const runWithStandIns = (
  text: string,
  step: string,
  standIns: Record<string, string>,
  files: Record<string, string> = {},
  env: Record<string, string> = {}
) =>
  withFolder((dir) => {
    mkdirSync(join(dir, 'bin'));
    Object.entries(standIns).forEach(([name, script]) => {
      writeFileSync(join(dir, 'bin', name), script);
      chmodSync(join(dir, 'bin', name), 0o755);
    });
    Object.entries(files).forEach(([name, content]) =>
      writeFileSync(join(dir, name), content)
    );
    mkdirSync(join(dir, 'calls'));
    const run = runStep(
      step,
      dir,
      {
        PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
        HERE: dir,
        CALLS: join(dir, 'calls'),
        ...env
      },
      text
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

// Keeps the arguments of every call, one file per call named by the time and
// the process (two calls in one pipeline run at once), each ended by a NUL.
const RECORD = `printf '%s\\0' "$@" > "$CALLS/$(date +%s%N).$$"
`;

// A stand-in gh: it answers the issue list from issues.json through jq as
// `gh api --jq` does, and a POST with {} (or refuses it when told to).
const GH = `#!/usr/bin/env bash
${RECORD}if [[ " $* " == *" -X POST "* ]]; then
  [[ -n "$REFUSE" ]] && { echo 'HTTP 403: Resource not accessible by integration' >&2; exit 1; }
  echo '{}'
  exit 0
fi
filter=
while (($#)); do
  [[ $1 == --jq ]] && filter=$2
  shift
done
jq -r "$filter" "$HERE/issues.json"
`;

export const BOT = 'github-actions[bot]';
export const REPO = 'owner/repo';
export const RUN = 'https://github.com/owner/repo/actions/runs/42';

export type Issue = {
  number: number;
  title: string;
  user: { login: string };
  pull_request?: { url: string };
};

/** Runs the step that opens an issue, with these issues open. */
export const runReport = (
  text: string,
  step: string,
  issues: Issue[],
  env: Record<string, string> = {}
) =>
  runWithStandIns(
    text,
    step,
    { gh: GH },
    { 'issues.json': JSON.stringify(issues) },
    { GH_TOKEN: 'the-run-token', GH_REPO: REPO, RUN_URL: RUN, ...env }
  );

/** The value of a `-f name=value` field of a gh call. */
export const field = (call: string[], name: string) =>
  call.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);

/** The calls that wrote something. */
export const posts = (calls: string[][]) =>
  calls.filter((c) => c.join(' ').includes('-X POST'));
