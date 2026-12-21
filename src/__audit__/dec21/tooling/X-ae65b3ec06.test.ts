/**
 * @jest-environment node
 */
// X-ae65b3ec06: deploy.sh prints the live site's version.txt as it comes.
//
// After the upload, deploy.sh reads ${URL}version.txt with curl and, when it
// is not the build's, says "version.txt says '<what the site said>'" and
// exits 1. The site chooses that text, with no limit on its length: escape
// sequences in it reach the maintainer's terminal, so a site that answers for
// the attacker can clear the screen and print a forged "Live: ..." line over
// the failure. The exit code stays 1.
//
// Correct behaviour: nothing the site sends reaches the terminal as a control
// character; a version.txt that is not "<commit> <network>" is not echoed.
// (The same as F-a74325ae21 for verify.mjs.)
//
// The test runs the lines of deploy.sh that check the live version, as they
// are written there, in bash with deploy.sh's options and a stand-in for curl
// that answers what the case asks. Nothing calls the network, and every
// folder made here is removed again.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// src/__audit__/dec21/tooling -> the repository root is four levels up.
const ROOT = join(__dirname, '..', '..', '..', '..');

// From the line that reads the live version.txt to the line that says the
// site is live, as deploy.sh writes them.
const liveCheck = () => {
  const lines = readFileSync(join(ROOT, 'deploy.sh'), 'utf8').split('\n');
  const start = lines.findIndex((l) => /^live=.*version\.txt/.test(l));
  const end = lines.findIndex(
    (l, at) => at > start && /^echo "Live:/.test(l)
  );
  if (start < 0 || end < 0) {
    throw new Error('deploy.sh no longer checks the live version.txt here');
  }
  return lines.slice(start, end + 1).join('\n');
};

const COMMIT = 'a'.repeat(40);
const ESC = '\u001b';

const deployCheck = (live: string) => {
  const dir = mkdtempSync(join(tmpdir(), 'mvxsafe-deploy-live-'));
  try {
    mkdirSync(join(dir, 'bin'));
    mkdirSync(join(dir, 'build'));
    writeFileSync(join(dir, 'build', 'version.txt'), `${COMMIT} mainnet\n`);
    writeFileSync(join(dir, 'live.txt'), live);
    writeFileSync(
      join(dir, 'bin', 'curl'),
      `#!/usr/bin/env bash\ncat "${join(dir, 'live.txt')}"\n`
    );
    chmodSync(join(dir, 'bin', 'curl'), 0o755);
    return spawnSync('bash', ['-c', `set -euo pipefail\n${liveCheck()}`], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
        URL: 'https://mvxsafe.io/',
        COMMIT,
        NETWORK: 'mainnet'
      }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

// Any C0 control but the newline, DEL, and any C1 control.
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

describe('X-ae65b3ec06: deploy.sh never prints control characters from the site', () => {
  it('says the site is live when it serves this build (control)', () => {
    const run = deployCheck(`${COMMIT} mainnet\n`);
    expect(run.status).toBe(0);
    expect(run.stdout).toBe('Live: aaaaaaa on mainnet.\n');
  });

  it('names the commit an honest site says it is (control)', () => {
    const said = `${'b'.repeat(40)} mainnet`;
    const run = deployCheck(`${said}\n`);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain(said);
  });

  it('does not pass escape sequences from version.txt to the terminal', () => {
    const run = deployCheck(
      `${ESC}[2J${ESC}[HLive: ${COMMIT.slice(0, 7)} on mainnet.${ESC}[8m`
    );
    expect(run.status).toBe(1);
    expect({ control: CONTROL.exec(run.stdout)?.[0] }).toEqual({
      control: undefined
    });
    expect(run.stdout).not.toContain('Live: ');
  });
});
