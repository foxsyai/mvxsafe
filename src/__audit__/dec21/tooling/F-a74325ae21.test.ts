/**
 * @jest-environment node
 */
// F-a74325ae21: verify.mjs prints the site's own version.txt as it comes.
//
// When the site differs from the signed release, scripts/release/verify.mjs
// lists the files that differ, then asks the site for /version.txt and prints
// its first 80 characters, trimmed and nothing else, before the FAILED line.
// The site under check chooses that text. Escape sequences in it reach the
// terminal: `ESC[2J ESC[H` clears the screen, a fake "OK: ... serves exactly
// release ..." line follows, and `ESC[8m` hides what comes after it, the
// FAILED line among it. The exit code stays 1, so CI is not fooled, but a
// person who checks a changed site by hand reads OK.
//
// Correct behaviour: nothing the site sends reaches the terminal as a control
// character; a version.txt that is not "<commit> <network>" is not echoed.
//
// The test runs the real verify.mjs on a manifest signed with a key made here,
// against a local server that serves a changed site. Nothing leaves the
// machine, and every folder made here is removed again.
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  manifestBytes,
  signManifest
} from '../../../../scripts/release/manifest.js';

// src/__audit__/dec21/tooling -> the repository root is four levels up.
const ROOT = join(__dirname, '..', '..', '..', '..');

const ESC = '\u001b';
const FORGED =
  `${ESC}[2J${ESC}[H` +
  'OK: https://mvxsafe.io serves exactly release v1.0.2 (ee35295)' +
  `${ESC}[8m`;

const manifest = () => ({
  name: 'mvxsafe',
  version: '1.0.0',
  commit: 'a'.repeat(40),
  network: 'mainnet',
  site: 'https://mvxsafe.io',
  archive: {
    name: 'mvxsafe-v1.0.0-mainnet.tar.gz',
    sha256: 'b'.repeat(64),
    size: 1234
  },
  files: { 'index.html': 'c'.repeat(64), 'version.txt': 'd'.repeat(64) },
  published: '2026-12-08T10:00:00Z',
  notes: 'A release made for the test.'
});

// The site under check: every path answers 404 but /version.txt, which says
// what the case asks.
const serve = (versionTxt: string) =>
  new Promise<Server>((done) => {
    const server = createServer((request, response) => {
      if (request.url === '/version.txt') {
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end(versionTxt);
      } else {
        response.writeHead(404);
        response.end();
      }
    });
    server.listen(0, '127.0.0.1', () => done(server));
  });

// Runs node on these arguments, asynchronously, so that this process can
// answer as the site meanwhile.
const runNode = (args: string[]) =>
  new Promise<{ status: number | null; stdout: string }>((done, fail) => {
    const child = spawn(process.execPath, args, {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.on('error', fail);
    child.on('close', (status) => done({ status, stdout }));
  });

// verify.mjs as a person runs it, on a release signed by a key made here.
const verify = async (versionTxt: string) => {
  const dir = mkdtempSync(join(tmpdir(), 'mvxsafe-verify-'));
  const server = await serve(versionTxt);
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const privatePem = privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString();
    const bytes = manifestBytes(manifest());
    writeFileSync(join(dir, 'release.json'), bytes);
    writeFileSync(
      join(dir, 'release.json.sig'),
      signManifest(bytes, privatePem) + '\n'
    );
    writeFileSync(
      join(dir, 'key.pub'),
      publicKey.export({ type: 'spki', format: 'pem' }).toString()
    );
    const { port } = server.address() as AddressInfo;
    return await runNode([
      join(ROOT, 'scripts', 'release', 'verify.mjs'),
      '--dir',
      dir,
      '--key',
      join(dir, 'key.pub'),
      '--site',
      `http://127.0.0.1:${port}/`
    ]);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
};

// Any C0 control but the newline, DEL, and any C1 control.
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

describe('F-a74325ae21: verify.mjs never prints control characters from the site', () => {
  it('names the commit an honest site says it is (control)', async () => {
    const said = `${'e'.repeat(40)} mainnet`;
    const run = await verify(`${said}\n`);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain(`The site says it is "${said}"`);
    expect(run.stdout).toContain('FAILED: ');
  });

  it('does not pass escape sequences from version.txt to the terminal', async () => {
    const run = await verify(FORGED);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('FAILED: ');
    expect({ control: CONTROL.exec(run.stdout)?.[0] }).toEqual({
      control: undefined
    });
    expect(run.stdout).not.toContain('serves exactly release v1.0.2');
  });
});
