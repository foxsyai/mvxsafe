/**
 * @jest-environment node
 */
// The signed release (scripts/release): a manifest of every file of the built
// mainnet site, signed with the maintainers' Ed25519 key, which anyone can
// check against what mvxsafe.io serves.
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  compareSite,
  hashTree,
  keyFingerprint,
  manifestBytes,
  parseManifest,
  signManifest,
  verifyManifest
} from '../../scripts/release/manifest.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

const SITE_FILES: Record<string, string> = {
  'index.html': '<!doctype html><script src="/assets/index-abc.js"></script>',
  'assets/index-abc.js': 'console.log("mvxsafe")',
  'version.txt': `${'a'.repeat(40)} mainnet\n`
};

const good = () => ({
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
  files: Object.fromEntries(
    Object.entries(SITE_FILES).map(([path, body]) => [path, sha(body)])
  ),
  published: '2026-12-08T10:00:00Z',
  notes: 'The first public release.'
});

const keys = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  };
};

const reparse = (change: (m: any) => void) => {
  const manifest: any = good();
  change(manifest);
  return () =>
    parseManifest(new TextEncoder().encode(JSON.stringify(manifest)));
};

describe('the release manifest', () => {
  it('has one byte form, whatever order its files were listed in', () => {
    const a = good();
    const b = { ...good(), files: {} as Record<string, string> };
    for (const path of Object.keys(a.files).reverse()) {
      b.files[path] = a.files[path as keyof typeof a.files];
    }
    const bytesA = manifestBytes(a);
    expect(Buffer.from(manifestBytes(b))).toEqual(Buffer.from(bytesA));
    expect(Buffer.from(bytesA).toString().endsWith('}\n')).toBe(true);
  });

  it('reads back what it writes', () => {
    expect(parseManifest(manifestBytes(good()))).toEqual(good());
  });

  it.each([
    ['an unknown field', (m: any) => (m.extra = 1)],
    ['another name', (m: any) => (m.name = 'mvxsafe-fork')],
    ['another network', (m: any) => (m.network = 'devnet')],
    ['a version that is not plain', (m: any) => (m.version = '1.0.0-rc1')],
    ['a short commit', (m: any) => (m.commit = 'a'.repeat(7))],
    [
      'a file hash that is not sha256',
      (m: any) => (m.files['index.html'] = 'x')
    ],
    [
      'a path that climbs out',
      (m: any) => (m.files['../etc/passwd'] = 'c'.repeat(64))
    ],
    ['an absolute path', (m: any) => (m.files['/index.html'] = 'c'.repeat(64))],
    ['a backslash', (m: any) => (m.files['assets\\a.js'] = 'c'.repeat(64))],
    ['a query in a path', (m: any) => (m.files['a.js?v=1'] = 'c'.repeat(64))],
    ['no index.html', (m: any) => delete m.files['index.html']],
    ['no version.txt', (m: any) => delete m.files['version.txt']],
    [
      'notes longer than 1,500 characters',
      (m: any) => (m.notes = 'x'.repeat(1501))
    ],
    ['a negative size', (m: any) => (m.archive.size = -1)]
  ])('refuses %s', (_, change) => {
    expect(reparse(change)).toThrow();
  });
});

describe('the signature', () => {
  it('verifies with the key that signed, and with no other', () => {
    const maintainers = keys();
    const someoneElse = keys();
    const bytes = manifestBytes(good());
    const signature = signManifest(bytes, maintainers.privatePem);
    expect(verifyManifest(bytes, signature, maintainers.publicPem)).toBe(true);
    expect(verifyManifest(bytes, signature, someoneElse.publicPem)).toBe(false);
  });

  it('fails when one byte of the manifest changes', () => {
    const maintainers = keys();
    const bytes = manifestBytes(good());
    const signature = signManifest(bytes, maintainers.privatePem);
    const changed = Uint8Array.from(bytes);
    changed[20] ^= 1;
    expect(verifyManifest(changed, signature, maintainers.publicPem)).toBe(
      false
    );
  });

  it('fails for a signature that is not one, and for a key that is not Ed25519', () => {
    const maintainers = keys();
    const bytes = manifestBytes(good());
    expect(
      verifyManifest(bytes, 'not base64 at all', maintainers.publicPem)
    ).toBe(false);
    expect(verifyManifest(bytes, '', maintainers.publicPem)).toBe(false);
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const rsaPublic = rsa.publicKey
      .export({ type: 'spki', format: 'pem' })
      .toString();
    const rsaPrivate = rsa.privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString();
    expect(() => signManifest(bytes, rsaPrivate)).toThrow(/Ed25519/);
    expect(
      verifyManifest(
        bytes,
        signManifest(bytes, maintainers.privatePem),
        rsaPublic
      )
    ).toBe(false);
  });

  it('signs with a key kept under a passphrase', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const locked = privateKey
      .export({
        type: 'pkcs8',
        format: 'pem',
        cipher: 'aes-256-cbc',
        passphrase: 'a long passphrase'
      })
      .toString();
    const bytes = manifestBytes(good());
    const signature = signManifest(bytes, locked, 'a long passphrase');
    const publicPem = publicKey
      .export({ type: 'spki', format: 'pem' })
      .toString();
    expect(verifyManifest(bytes, signature, publicPem)).toBe(true);
    expect(() => signManifest(bytes, locked, 'the wrong one')).toThrow();
  });

  it('names a key by a fingerprint anyone can compare', () => {
    const maintainers = keys();
    const print = keyFingerprint(maintainers.publicPem);
    expect(print).toMatch(/^SHA256:[0-9a-f]{4}( [0-9a-f]{4}){15}$/);
    expect(keyFingerprint(maintainers.publicPem)).toBe(print);
    expect(keyFingerprint(keys().publicPem)).not.toBe(print);
  });
});

describe('the site against the release', () => {
  const serve =
    (files: Record<string, string>, status: Record<string, number> = {}) =>
    async (url: string) => {
      const path = new URL(url).pathname.slice(1);
      const code = status[path] ?? (path in files ? 200 : 404);
      return {
        status: code,
        ok: code === 200,
        arrayBuffer: async () =>
          new TextEncoder().encode(files[path] ?? '').buffer
      };
    };

  it('finds nothing when the site serves every file as released', async () => {
    expect(await compareSite(good(), serve(SITE_FILES))).toEqual([]);
  });

  it('names a file that differs, one that is missing and one that redirects', async () => {
    const files = {
      ...SITE_FILES,
      'assets/index-abc.js': 'console.log("changed")'
    };
    delete (files as Record<string, string>)['version.txt'];
    const problems = await compareSite(
      good(),
      serve(files, { 'index.html': 302 })
    );
    expect(problems.map((p: { path: string }) => p.path).sort()).toEqual(
      ['assets/index-abc.js', 'index.html', 'version.txt'].sort()
    );
  });

  it('reads every file from the release site, never from another host', async () => {
    const asked: string[] = [];
    const fetcher = async (url: string) => {
      asked.push(url);
      return serve(SITE_FILES)(url);
    };
    await compareSite(good(), fetcher, 'https://mvxsafe.io/');
    expect(asked.length).toBe(Object.keys(SITE_FILES).length);
    expect(asked.every((url) => url.startsWith('https://mvxsafe.io/'))).toBe(
      true
    );
  });
});

describe('hashing a built site', () => {
  it('lists every file by its path and sha256, in order', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mvxsafe-release-test-'));
    try {
      mkdirSync(join(dir, 'assets'));
      for (const [path, body] of Object.entries(SITE_FILES)) {
        writeFileSync(join(dir, path), body);
      }
      const tree = hashTree(dir);
      expect(Object.keys(tree)).toEqual([
        'assets/index-abc.js',
        'index.html',
        'version.txt'
      ]);
      expect(tree['index.html']).toBe(sha(SITE_FILES['index.html']));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
