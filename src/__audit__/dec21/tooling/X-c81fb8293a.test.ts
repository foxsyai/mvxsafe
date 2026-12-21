/**
 * @jest-environment node
 */
// X-c81fb8293a and X-916bb74f81: the live-site checks under scripts/ops print
// the page's own text as it comes.
//
// guide-metamask-check.mjs prints the title of the #metamask section and the
// content-policy messages of the page; snap-frame-check.mjs prints the short
// texts of the connect panel, the policy header and the content-policy
// messages. The checked site chooses all of them. Escape sequences in them
// reach the terminal before the FAIL lines, so a changed site can clear the
// screen, print a forged OK and hide the rest. The exit code stays 1.
//
// Correct behaviour: nothing the site sends reaches the terminal as a control
// character. (The same class as F-a74325ae21 for verify.mjs.)
//
// The test runs each script, as it is here, in a throwaway folder where
// @playwright/test is a stand-in: its page answers what the case asks (the
// section's title, the panel's texts, a policy header and a console message,
// each with escape sequences) and opens nothing. Nothing calls the network,
// and every folder made here is removed again.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// src/__audit__/dec21/tooling -> the repository root is four levels up.
const ROOT = join(__dirname, '..', '..', '..', '..');

const ESC = '\u001b';
const FORGED = `${ESC}[2J${ESC}[HOK: all good${ESC}[8m`;

// A stand-in for @playwright/test. Every page.evaluate answers the next value
// of FAKE.evaluate; every console listener hears FAKE.console; page.goto
// answers with FAKE.headers.
const PLAYWRIGHT = `
const fake = JSON.parse(process.env.FAKE);
let asked = 0;
const listeners = [];
const locator = { first: () => locator, click: async () => {} };
const page = {
  addInitScript: async () => {},
  on: (event, listener) => {
    if (event === 'console') listeners.push(listener);
  },
  goto: async () => {
    for (const listener of listeners)
      for (const text of fake.console) listener({ text: () => text });
    return { headers: () => fake.headers };
  },
  waitForTimeout: async () => {},
  evaluate: async () => fake.evaluate[asked++],
  getByRole: () => locator,
  getByText: () => locator,
  frames: () => [],
  request: {
    get: async () => ({
      status: () => 200,
      headers: () => ({ 'content-type': 'application/pdf' })
    })
  }
};
const context = {
  newPage: async () => page,
  addInitScript: async () => {},
  on: () => {}
};
export const chromium = {
  launch: async () => ({ newContext: async () => context, close: async () => {} })
};
`;

const runCheck = (script: string, fake: object) => {
  const dir = mkdtempSync(join(tmpdir(), 'mvxsafe-ops-check-'));
  try {
    mkdirSync(join(dir, 'scripts', 'ops'), { recursive: true });
    for (const file of readdirSync(join(ROOT, 'scripts', 'ops'))) {
      cpSync(
        join(ROOT, 'scripts', 'ops', file),
        join(dir, 'scripts', 'ops', file)
      );
    }
    const fakeDir = join(dir, 'node_modules', '@playwright', 'test');
    mkdirSync(fakeDir, { recursive: true });
    writeFileSync(
      join(fakeDir, 'package.json'),
      JSON.stringify({
        name: '@playwright/test',
        type: 'module',
        main: 'index.js'
      })
    );
    writeFileSync(join(fakeDir, 'index.js'), PLAYWRIGHT);
    return spawnSync(process.execPath, [join(dir, 'scripts', 'ops', script)], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        SITE: 'https://mvxsafe.io',
        FAKE: JSON.stringify(fake)
      }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

// Any C0 control but the newline, DEL, and any C1 control.
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

describe('X-c81fb8293a: guide-metamask-check.mjs never prints control characters from the page', () => {
  const guide = (title: string, message: string) =>
    runCheck('guide-metamask-check.mjs', {
      headers: {},
      console: [message],
      evaluate: [
        { top: 0, title, scrollY: 100 },
        { src: 'v.mp4', duration: 300, readyState: 4, error: null },
        []
      ]
    });

  it('passes an honest page and names its section (control)', () => {
    const run = guide('MetaMask', 'nothing to say');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(
      'the page has a section #metamask, "MetaMask"'
    );
  });

  it('does not pass escape sequences from the page to the terminal', () => {
    const run = guide(FORGED, `Content Security Policy ${FORGED}`);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('FAILED');
    expect({ control: CONTROL.exec(run.stdout)?.[0] }).toEqual({
      control: undefined
    });
  });
});

describe('X-916bb74f81: snap-frame-check.mjs never prints control characters from the page', () => {
  const snap = (texts: string[], policy: string, message: string) =>
    runCheck('snap-frame-check.mjs', {
      headers: { 'content-security-policy': policy },
      console: [message],
      evaluate: [texts]
    });

  it('names what the panel offers (control)', () => {
    const run = snap(['Ledger'], 'frame-src https://x', 'none');
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('chooser: Ledger');
    expect(run.stdout).toContain('policy frame-src https://x');
  });

  it('does not pass escape sequences from the page to the terminal', () => {
    const run = snap(
      [`${FORGED} wallet`, `${ESC}[8m ledger`],
      `frame-src ${FORGED}`,
      `Content Security Policy ${FORGED}`
    );
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('FAIL: ');
    expect({ control: CONTROL.exec(run.stdout)?.[0] }).toEqual({
      control: undefined
    });
  });
});
