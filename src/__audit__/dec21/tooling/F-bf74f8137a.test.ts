/**
 * @jest-environment node
 */
// F-bf74f8137a: the hand check misses other-case spellings of the steering
// files at the root.
//
// The review workflow's step "A change to the CI or the review is checked by
// hand" sends a pull request to a maintainer when it changes what steers the
// reviewer or the programs around it. It matches CLAUDE.md, CLAUDE.local.md
// and AGENTS.md in any letter case, but .claude/, .claude-plugin/, .mcp.json
// and the root files (bunfig.toml, .npmrc, .env, .env.*, ...) only as written.
// A pull request that adds .Claude/settings.json, .MCP.json or
// .Env.production passes it, and the clean-up does not take them away either.
// The runner's disk tells the letters apart, but a maintainer's Mac by default
// does not: after a merge or a checkout there, .claude/settings.json opens the
// author's file, a hook that Claude Code runs, and .npmrc or .env the author's
// settings for pnpm or Vite, none of them checked by hand.
//
// Correct behaviour: at the root, where the tools look for them, these names
// are sent to a hand check and cleaned up in any letter case, as CLAUDE.md is.
// The same at every depth since the same day: src/tests/reviewWorkflow.test.ts
// sends a nested src/.Claude/ to a hand check too.
//
// The test runs both real steps, as the workflow writes them, on a merge that
// brings one file.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runStep, withMerge } from '__audit__/dec05/ops/lib/reviewStep';

const HAND_CHECK = 'A change to the CI or the review is checked by hand';
const CLEAN_UP = 'Claude Code configuration from main';
const TEXT = 'written by the pull request\n';

// Both steps on one merge: is the path sent to a hand check, and does the
// clean-up take the pull request's file away?
const judge = (path: string) =>
  withMerge({ [path]: TEXT }, (dir) => {
    const flagged = runStep(HAND_CHECK, dir).status === 1;
    expect(runStep(CLEAN_UP, dir).status).toBe(0);
    const file = join(dir, path);
    const kept = existsSync(file) && readFileSync(file, 'utf8') === TEXT;
    return { flagged, steered: !kept };
  });

describe('F-bf74f8137a: the hand check takes the root steering files in any letter case', () => {
  it.each([
    '.Claude/settings.json',
    '.CLAUDE/hooks/run.sh',
    '.Claude-Plugin/plugin.json',
    '.MCP.json',
    '.Mcp.Json',
    'Bunfig.toml',
    '.BUNFIG.TOML',
    '.NPMRC',
    '.Npmrc',
    '.Env',
    '.ENV',
    '.Env.production',
    '.env.LOCAL',
    '.ENV.EXAMPLE'
  ])('sends %s to a hand check, and the clean-up takes it', (path) => {
    expect({ path, ...judge(path) }).toEqual({
      path,
      flagged: true,
      steered: true
    });
  });

  it.each(['.Claude.json', '.RIPGREPRC'])(
    'sends %s at the root to a hand check',
    (path) => {
      expect(judge(path).flagged).toBe(true);
    }
  );

  it.each(['.env.example', 'src/multisig/actions.ts'])(
    'leaves %s to the review (control)',
    (path) => {
      expect({ path, ...judge(path) }).toEqual({
        path,
        flagged: false,
        steered: false
      });
    }
  );
});
