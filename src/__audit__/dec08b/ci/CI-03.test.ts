/**
 * @jest-environment node
 */
// CI-03: the hand check skips everything inside a folder named .env.example.
//
// The step "A change to the CI or the review is checked by hand" sends a pull
// request to a maintainer when it changes what steers the reviewer: CLAUDE.md,
// CLAUDE.local.md, AGENTS.md, .claude/, .claude-plugin/ and .mcp.json at any
// depth, the names the next step removes or takes from main. One name is
// excepted, the template .env.example at the root, with the pathspec
// ":(exclude).env.example". An exclusion holds for every other pathspec of the
// same command, and a pathspec without a wildcard also matches all inside a
// folder of that name. The repository has no .env.example, so a pull request
// can add a folder with that name: nothing in it is sent to a hand check, not
// its CLAUDE.md, its AGENTS.md, its .claude/ or its .mcp.json.
//
// The clean-up still removes those files before this review, so they do not
// steer it. But the review then passes or fails without the hand check that
// the workflow and AGENTS.md promise for such files, and once merged a nested
// CLAUDE.md or AGENTS.md steers every coding agent that works in its folder.
//
// Correct behaviour: the hand check names every file the clean-up takes away
// (src/tests/reviewWorkflow.test.ts checks the same for other folders). The
// test runs both real steps on a merge that brings one file.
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
    const hand = runStep(HAND_CHECK, dir);
    expect([0, 1]).toContain(hand.status);
    const named = hand.output.includes(path);
    expect(runStep(CLEAN_UP, dir).status).toBe(0);
    const file = join(dir, path);
    const kept = existsSync(file) && readFileSync(file, 'utf8') === TEXT;
    return { path, handCheck: hand.status === 1 && named, takenAway: !kept };
  });

describe('CI-03: the hand check names every file the clean-up takes away', () => {
  it.each(['docs/CLAUDE.md', 'src/.claude/settings.json', 'scripts/.mcp.json'])(
    'sends %s to a hand check (control)',
    (path) => {
      expect(judge(path)).toEqual({ path, handCheck: true, takenAway: true });
    }
  );

  it.each(['.env.example', '.env.example/notes.txt'])(
    'leaves %s to the review, as the clean-up leaves it (control)',
    (path) => {
      expect(judge(path)).toEqual({ path, handCheck: false, takenAway: false });
    }
  );

  it.each([
    '.env.example/CLAUDE.md',
    '.env.example/AGENTS.md',
    '.env.example/.claude/settings.json',
    '.env.example/.claude-plugin/plugin.json',
    '.env.example/.mcp.json',
    '.env.example/docs/claude.local.md'
  ])('sends %s to a hand check, as the clean-up takes it away', (path) => {
    // Today: handCheck is false, while takenAway is true.
    expect(judge(path)).toEqual({ path, handCheck: true, takenAway: true });
  });
});
