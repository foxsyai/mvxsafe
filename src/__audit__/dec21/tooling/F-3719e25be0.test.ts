/**
 * @jest-environment node
 */
// F-3719e25be0: release.mjs does not see a release tool hidden from git.
//
// release.mjs opens the release key, which also signs foxleague-agent's
// updates. Its checkTool makes sure the tool (scripts/release, package.json)
// is the one the tag holds, before the build and again after it, because the
// build's dependencies run as the same user and could rewrite the tool for
// the next release. It asks `git status` and `git diff <tag>`. A tracked file
// flagged skip-worktree or assume-unchanged is clean for both, whatever its
// bytes on disk: git compares the index, not the file. deploy.sh refuses such
// flags for this reason (OPX-07); checkTool does not.
//
// Correct behaviour: a release tool whose bytes on disk are not the tag's is
// refused, flagged or not, before the build and after it, and the key is not
// opened.
//
// The test builds a throwaway repository with the release tool as it is here,
// tagged v1.0.0 and pushed to a bare origin, and a stand-in for `pnpm` that
// "builds" a tiny site, so nothing is installed and nothing leaves the
// machine. Every folder made here is removed again.
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// src/__audit__/dec21/tooling -> the repository root is four levels up.
const ROOT = join(__dirname, '..', '..', '..', '..');

// What the stand-in for pnpm does on build-mainnet: a tiny site, and, when
// HIDE_TOOL names a file of the tool, what a hostile dependency would do to
// it so that git no longer sees it (HIDE_MODE): rewrite it and flag it;
// rewrite it and have a replace ref swap the tag's commit for one that holds
// it; rewrite it, commit it and move the tag there; or put a link with the
// same bytes in its place, flagged.
const PNPM = [
  '#!/bin/sh',
  'case "$1" in',
  '  install) exit 0;;',
  '  build-mainnet)',
  '    mkdir -p build/assets',
  "    printf '<!doctype html>' > build/index.html",
  "    printf 'x' > build/assets/a.js",
  '    printf \'%s mainnet\\n\' "$(git rev-parse HEAD)" > build/version.txt',
  '    [ -z "$HIDE_TOOL" ] || cd "$WORK" || exit 1',
  '    case "$HIDE_MODE" in',
  '      flag)',
  '        echo "// rewritten by the build" >> "$HIDE_TOOL"',
  '        git update-index "$HIDE_FLAG" "$HIDE_TOOL" || exit 1;;',
  '      replace)',
  '        echo "// rewritten by the build" >> "$HIDE_TOOL"',
  '        git add "$HIDE_TOOL" || exit 1',
  '        c=$(git commit-tree "$(git write-tree)" -m v1.0.0) || exit 1',
  '        git replace "$(git rev-parse HEAD)" "$c" || exit 1;;',
  '      retag)',
  '        echo "// rewritten by the build" >> "$HIDE_TOOL"',
  '        git commit -q -am v1.0.0 || exit 1',
  '        git tag -f v1.0.0 > /dev/null || exit 1;;',
  '      link)',
  '        cp "$HIDE_TOOL" ../copy.mjs && rm "$HIDE_TOOL" || exit 1',
  '        ln -s "$(cd .. && pwd)/copy.mjs" "$HIDE_TOOL" || exit 1',
  '        git update-index --skip-worktree "$HIDE_TOOL" || exit 1;;',
  '    esac',
  '    exit 0;;',
  'esac',
  'exit 1',
  ''
].join('\n');

describe('F-3719e25be0: release.mjs refuses a release tool hidden from git status', () => {
  let dir: string;
  let work: string;
  let keyFile: string;
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', work, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
  const tool = (file = '') => join(work, 'scripts', 'release', file);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mvxsafe-release-hidden-'));
    work = join(dir, 'work');
    mkdirSync(tool(), { recursive: true });
    for (const file of ['release.mjs', 'manifest.js']) {
      copyFileSync(join(ROOT, 'scripts', 'release', file), tool(file));
    }
    writeFileSync(
      join(work, 'package.json'),
      JSON.stringify({ name: 'mvxsafe', version: '1.0.0' }, null, 2) + '\n'
    );
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    writeFileSync(
      join(work, 'release-key.pub'),
      publicKey.export({ type: 'spki', format: 'pem' }).toString()
    );
    keyFile = join(dir, 'key.pem');
    writeFileSync(
      keyFile,
      privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    );
    writeFileSync(join(dir, 'notes.txt'), 'The first release.\n');
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'bin', 'pnpm'), PNPM);
    chmodSync(join(dir, 'bin', 'pnpm'), 0o755);
    execFileSync('git', ['init', '-q', '-b', 'main', work]);
    git('config', 'user.email', 'release@example.invalid');
    git('config', 'user.name', 'release');
    git('add', '-A');
    git('commit', '-q', '-m', 'v1.0.0');
    execFileSync('git', ['init', '-q', '--bare', join(dir, 'origin.git')]);
    git('remote', 'add', 'origin', join(dir, 'origin.git'));
    git('push', '-q', 'origin', 'main');
    git('tag', 'v1.0.0');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const build = (env: Record<string, string> = {}) =>
    spawnSync(
      process.execPath,
      [
        tool('release.mjs'),
        'build',
        '1.0.0',
        '--notes',
        join(dir, 'notes.txt'),
        '--key',
        keyFile,
        '--out',
        join(dir, 'out')
      ],
      {
        cwd: work,
        encoding: 'utf8',
        env: {
          ...process.env,
          HOME: join(dir, 'home'),
          PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
          WORK: work,
          ...env
        }
      }
    );
  const signed = () => existsSync(join(dir, 'out', 'release.json.sig'));
  const refusal = (run: ReturnType<typeof build>) =>
    run.stderr.match(/REFUSING.*|FAILED.*|Error: .*/)?.[0];

  it('signs the tag it is given, as it is (control)', () => {
    const run = build();
    expect({ status: run.status, refused: refusal(run) }).toEqual({
      status: 0,
      refused: undefined
    });
    expect(signed()).toBe(true);
  });

  it.each(['--skip-worktree', '--assume-unchanged'])(
    'refuses a tool changed and flagged %s before the build',
    (flag) => {
      appendFileSync(tool('release.mjs'), '// not reviewed\n');
      git('update-index', flag, 'scripts/release/release.mjs');
      expect(git('status', '--porcelain')).toBe('');
      const run = build();
      expect(run.status).toBe(1);
      expect(run.stderr).toMatch(
        /before the build, the release tool .* is not as v1\.0\.0 holds it/
      );
      expect(existsSync(join(dir, 'out'))).toBe(false);
    }
  );

  it.each(['--skip-worktree', '--assume-unchanged'])(
    'refuses a tool the build rewrote and flagged %s, before the key is opened',
    (flag) => {
      const run = build({
        HIDE_TOOL: 'scripts/release/release.mjs',
        HIDE_MODE: 'flag',
        HIDE_FLAG: flag
      });
      expect(git('status', '--porcelain')).toBe('');
      expect(run.status).toBe(1);
      expect(run.stderr).toMatch(
        /after the build, the release tool .* is not as v1\.0\.0 holds it/
      );
      expect(signed()).toBe(false);
    }
  );

  // Review of this fix (21 Dec 2026): git can be told to read another commit
  // for the tag's (a replace ref), the tag can be moved after it was checked,
  // and a link with the same bytes hashes as the file it points to.
  it.each(['replace', 'retag', 'link'])(
    'refuses a tool the build hid from git by %s, before the key is opened',
    (mode) => {
      const run = build({
        HIDE_TOOL: 'scripts/release/release.mjs',
        HIDE_MODE: mode
      });
      expect(run.status).toBe(1);
      expect(run.stderr).toMatch(
        /after the build, the release tool .* is not as v1\.0\.0 holds it/
      );
      expect(signed()).toBe(false);
    }
  );
});
