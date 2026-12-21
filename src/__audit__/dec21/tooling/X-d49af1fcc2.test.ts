/**
 * @jest-environment node
 */
// X-d49af1fcc2: verify.mjs takes an older signed release as the newest.
//
// Without a tag, verify.mjs reads release.json and its signature from
// GitHub's releases/latest, and the release watch runs it that way every day.
// Which release is "latest" is chosen by whoever can edit the releases, and
// an older release is signed by the same key as a newer one. So someone who
// can write both the site and the releases can roll the site back to an older
// release, with flaws since fixed, mark that release latest, and the check
// says OK. The version is compared only when a tag is asked for.
//
// Correct behaviour: the clone's package.json says which version main has
// reached (release.mjs signs a tag only when its package.json holds that
// version). A "latest" below it fails; a tag asked for below it is named as
// older.
//
// The test runs verify.mjs and manifest.js as they are here, from a throwaway
// clone whose package.json holds 1.0.2, with a stand-in for fetch that serves
// GitHub's release files and the site from this folder. Nothing calls the
// network, and every folder made here is removed again.
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  archiveName,
  ENTRY_PAGES,
  manifestBytes,
  REPOSITORY,
  signManifest
} from '../../../../scripts/release/manifest.js';

// src/__audit__/dec21/tooling -> the repository root is four levels up.
const ROOT = join(__dirname, '..', '..', '..', '..');
const CLONE_VERSION = '1.0.2';
const SITE = 'https://mvxsafe.io';
const GITHUB = `https://github.com/${REPOSITORY}/releases`;

// The stand-in for fetch: FAKE_WEB maps a URL to a file, every other URL
// answers 404.
const FETCH = `
import { readFileSync } from 'node:fs';
const web = JSON.parse(process.env.FAKE_WEB);
globalThis.fetch = async (input) => {
  const url = String(input instanceof Request ? input.url : input);
  return url in web
    ? new Response(readFileSync(web[url]), { status: 200 })
    : new Response('', { status: 404 });
};
`;

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

// verify.mjs in a clone at CLONE_VERSION. `latest` is the version GitHub
// names latest, `tag` one asked for by its tag; the site serves `served`.
type Case = { latest?: string; tag?: string; served: string };
const verify = ({ latest, tag, served }: Case) => {
  const dir = mkdtempSync(join(tmpdir(), 'mvxsafe-verify-latest-'));
  try {
    const tool = join(dir, 'clone', 'scripts', 'release');
    mkdirSync(tool, { recursive: true });
    for (const file of ['verify.mjs', 'manifest.js', 'package.json']) {
      copyFileSync(join(ROOT, 'scripts', 'release', file), join(tool, file));
    }
    writeFileSync(
      join(dir, 'clone', 'package.json'),
      JSON.stringify({ name: 'mvxsafe', version: CLONE_VERSION })
    );
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const privatePem = privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString();
    writeFileSync(
      join(dir, 'key.pub'),
      publicKey.export({ type: 'spki', format: 'pem' }).toString()
    );
    const web: Record<string, string> = {};
    const serve = (url: string, name: string, body: string | Uint8Array) => {
      writeFileSync(join(dir, name), body);
      web[url] = join(dir, name);
    };
    // Each release: its own index.html and version.txt, signed.
    const site = (version: string) => ({
      'index.html': `<!doctype html><title>v${version}</title>`,
      'version.txt': `${sha(version).slice(0, 40)} mainnet\n`
    });
    const release = (version: string, base: string) => {
      const files = site(version);
      const bytes = manifestBytes({
        name: 'mvxsafe',
        version,
        commit: sha(version).slice(0, 40),
        network: 'mainnet',
        site: SITE,
        archive: {
          name: archiveName(version),
          sha256: 'b'.repeat(64),
          size: 1
        },
        files: Object.fromEntries(
          Object.entries(files).map(([path, body]) => [path, sha(body)])
        ),
        published: '2026-12-08T10:00:00Z',
        notes: `v${version}`
      });
      serve(`${base}/release.json`, `release-${version}.json`, bytes);
      serve(
        `${base}/release.json.sig`,
        `release-${version}.sig`,
        signManifest(bytes, privatePem) + '\n'
      );
    };
    if (latest) release(latest, `${GITHUB}/latest/download`);
    if (tag) release(tag, `${GITHUB}/download/v${tag}`);
    const files = site(served);
    serve(`${SITE}/index.html`, 'site-index.html', files['index.html']);
    serve(`${SITE}/version.txt`, 'site-version.txt', files['version.txt']);
    for (const page of ENTRY_PAGES)
      web[`${SITE}${page}`] = web[`${SITE}/index.html`];
    writeFileSync(join(dir, 'fetch.mjs'), FETCH);
    return spawnSync(
      process.execPath,
      [
        '--import',
        join(dir, 'fetch.mjs'),
        join(tool, 'verify.mjs'),
        ...(tag ? [`v${tag}`] : []),
        '--key',
        join(dir, 'key.pub')
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, FAKE_WEB: JSON.stringify(web) }
      }
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe('X-d49af1fcc2: verify.mjs refuses a "latest" release older than the clone', () => {
  it('passes the newest release, served as signed (control)', () => {
    const run = verify({ latest: '1.0.2', served: '1.0.2' });
    expect(run.stdout).toContain(
      'OK: https://mvxsafe.io serves exactly release v1.0.2'
    );
    expect(run.status).toBe(0);
  });

  it('passes a release newer than an old clone (control)', () => {
    const run = verify({ latest: '1.1.0', served: '1.1.0' });
    expect(run.status).toBe(0);
  });

  it('fails when GitHub names an older release latest and the site serves it', () => {
    const run = verify({ latest: '1.0.1', served: '1.0.1' });
    expect(run.stdout).toMatch(/FAILED: .*v1\.0\.1.*older than v1\.0\.2/);
    expect(run.status).toBe(1);
  });

  it('names a release asked for by its tag as older than the clone', () => {
    const run = verify({ tag: '1.0.1', served: '1.0.1' });
    expect(run.stdout).toMatch(/v1\.0\.1 is older than v1\.0\.2/);
    expect(run.stdout).toContain('OK: ');
    expect(run.status).toBe(0);
  });
});
