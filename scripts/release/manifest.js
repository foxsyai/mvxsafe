// What a signed release of mvxsafe is, shared by the maintainers' tool
// (release.mjs) and the check anyone can run (verify.mjs).
//
// A release is the mainnet site exactly as it was built from a tag: every file
// of build/ by its path and sha256, in a small manifest (release.json) that the
// maintainers sign with their Ed25519 key (release.json.sig). The public half
// of that key is release-key.pub at the root of this repository. Anyone can
// then check that the files mvxsafe.io serves are the ones that were signed.
//
// Plain JavaScript with only Node's own modules, so a visitor can run the
// check from a clone with Node 22 and nothing installed.

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  KeyObject,
  randomBytes,
  scryptSync,
  sign as cryptoSign,
  verify as cryptoVerify
} from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const RELEASE_NAME = 'mvxsafe';
export const RELEASE_NETWORK = 'mainnet';
export const RELEASE_SITE = 'https://mvxsafe.io';
export const REPOSITORY = 'foxsyai/mvxsafe';
export const MAX_NOTES_CHARS = 1500;
export const MAX_FILES = 2000;

const HEX64 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
// A path as the site serves it: plain segments, no climbing out, nothing a URL
// would read differently from the file name.
const SEGMENT = /^[A-Za-z0-9._@+-]+$/;

const FIELDS = [
  'name',
  'version',
  'commit',
  'network',
  'site',
  'archive',
  'files',
  'published',
  'notes'
];
const ARCHIVE_FIELDS = ['name', 'sha256', 'size'];

/** [major, minor, patch] for a plain version, else null. */
export const parseVersion = (version) => {
  const match = VERSION.exec(String(version));
  return match ? match.slice(1).map(Number) : null;
};

export const archiveName = (version) =>
  `${RELEASE_NAME}-v${version}-${RELEASE_NETWORK}.tar.gz`;

export const isSafePath = (path) =>
  typeof path === 'string' &&
  path.length > 0 &&
  path.length <= 300 &&
  path
    .split('/')
    .every((part) => SEGMENT.test(part) && part !== '.' && part !== '..');

const fail = (why) => {
  throw new Error(`the release manifest ${why}`);
};

const sortedFiles = (files) =>
  Object.fromEntries(
    Object.keys(files)
      .sort()
      .map((path) => [path, files[path]])
  );

/**
 * The one byte form of a manifest: fixed field order, files sorted by path,
 * two-space JSON and a final newline. What is signed is exactly these bytes.
 */
export const manifestBytes = (manifest) =>
  new TextEncoder().encode(
    JSON.stringify(
      {
        name: manifest.name,
        version: manifest.version,
        commit: manifest.commit,
        network: manifest.network,
        site: manifest.site,
        archive: {
          name: manifest.archive.name,
          sha256: manifest.archive.sha256,
          size: manifest.archive.size
        },
        files: sortedFiles(manifest.files),
        published: manifest.published,
        notes: manifest.notes
      },
      null,
      2
    ) + '\n'
  );

/** Reads a manifest and refuses anything that is not exactly one. */
export const parseManifest = (bytes) => {
  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    fail('is not JSON');
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    fail('is not an object');
  }
  for (const key of Object.keys(manifest)) {
    if (!FIELDS.includes(key)) fail(`has an unknown field ${JSON.stringify(key).slice(0, 40)}`);
  }
  if (manifest.name !== RELEASE_NAME) fail(`is not one of ${RELEASE_NAME}`);
  if (!parseVersion(manifest.version)) fail('has a version that is not plain major.minor.patch');
  if (!COMMIT.test(String(manifest.commit))) fail('has no full commit');
  if (manifest.network !== RELEASE_NETWORK) fail(`is not a ${RELEASE_NETWORK} release`);
  if (manifest.site !== RELEASE_SITE) fail(`is not for ${RELEASE_SITE}`);
  const archive = manifest.archive;
  if (!archive || typeof archive !== 'object' || Array.isArray(archive)) fail('has no archive');
  for (const key of Object.keys(archive)) {
    if (!ARCHIVE_FIELDS.includes(key)) fail('has an unknown archive field');
  }
  if (archive.name !== archiveName(manifest.version)) fail('names another archive');
  if (!HEX64.test(String(archive.sha256))) fail('has no archive sha256');
  if (!Number.isSafeInteger(archive.size) || archive.size <= 0) fail('has no archive size');
  const files = manifest.files;
  if (!files || typeof files !== 'object' || Array.isArray(files)) fail('lists no files');
  const paths = Object.keys(files);
  if (paths.length === 0 || paths.length > MAX_FILES) fail('lists no files, or too many');
  for (const path of paths) {
    if (!isSafePath(path)) fail(`has a path that is not plain: ${JSON.stringify(path).slice(0, 60)}`);
    if (!HEX64.test(String(files[path]))) fail(`has no sha256 for ${path}`);
  }
  for (const needed of ['index.html', 'version.txt']) {
    if (!(needed in files)) fail(`does not list ${needed}`);
  }
  if (!STAMP.test(String(manifest.published))) fail('has no publication time');
  if (typeof manifest.notes !== 'string' || manifest.notes.length > MAX_NOTES_CHARS) {
    fail(`has notes that are not text of at most ${MAX_NOTES_CHARS} characters`);
  }
  return { ...manifest, files: sortedFiles(files) };
};

// --- the release key on disk ---------------------------------------------------
//
// The private key sealed with AES-256-GCM under a key that scrypt derives from
// the passphrase: N 2^18, r 8, p 1, so every guess at a copied file costs about
// 256 MiB and most of a second. The PKCS#8 encryption Node writes costs 2,048
// PBKDF2 rounds a guess (ops review of 5 Dec 2026). The public half is kept in
// the clear, so a release checks it is the right key before the build and asks
// for the passphrase only after it.
//
// FOXSY signs every project with one key (6 Dec 2026): the one foxleague-agent
// made on 20 Nov 2026, which its installed agents check every update against.
// That file is PKCS#8 under a passphrase, and it is read as it is: how well it
// is sealed is decided there, where the key matters most. Its public half shows
// only once the passphrase opens it, so a release checks it after the build.

const KEY_LABEL = 'MVXSAFE RELEASE KEY';
export const KEY_SCRYPT = Object.freeze({ N: 2 ** 18, r: 8, p: 1 });
export const MIN_PASSPHRASE = 16;

const derive = (passphrase, salt, { N, r, p }) =>
  scryptSync(passphrase.normalize('NFC'), salt, 32, { N, r, p, maxmem: 2 * 128 * N * r + (1 << 20) });

const toEd25519Private = (key) => {
  const object = key instanceof KeyObject ? key : createPrivateKey(key);
  if (object.type !== 'private' || object.asymmetricKeyType !== 'ed25519') {
    throw new Error('the release key must be Ed25519');
  }
  return object;
};

/** The key file's text: the private key sealed under the passphrase, the public half in the clear. */
export const sealKey = (privateKey, passphrase, params = KEY_SCRYPT) => {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE) {
    throw new Error(`the passphrase must have at least ${MIN_PASSPHRASE} characters`);
  }
  const key = toEd25519Private(privateKey);
  const publicDer = createPublicKey(key).export({ type: 'spki', format: 'der' });
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derive(passphrase, salt, params), iv);
  cipher.setAAD(Buffer.concat([Buffer.from(KEY_LABEL), publicDer]));
  const data = Buffer.concat([cipher.update(key.export({ type: 'pkcs8', format: 'der' })), cipher.final()]);
  const body = {
    format: 1,
    kdf: 'scrypt',
    N: params.N,
    r: params.r,
    p: params.p,
    salt: salt.toString('base64'),
    cipher: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
    public: publicDer.toString('base64')
  };
  const lines = Buffer.from(JSON.stringify(body)).toString('base64').match(/.{1,64}/g);
  return `-----BEGIN ${KEY_LABEL}-----\n${lines.join('\n')}\n-----END ${KEY_LABEL}-----\n`;
};

export const isSealedKey = (text) => String(text).includes(`-----BEGIN ${KEY_LABEL}-----`);

const readSealed = (text) => {
  const match = new RegExp(`-----BEGIN ${KEY_LABEL}-----([A-Za-z0-9+/=\\s]+)-----END ${KEY_LABEL}-----`).exec(String(text));
  let body;
  try {
    body = JSON.parse(Buffer.from(match[1].replace(/\s+/g, ''), 'base64').toString('utf8'));
  } catch {
    throw new Error('the key file is not a sealed release key');
  }
  const { format, kdf, N, r, p, cipher } = body ?? {};
  if (
    format !== 1 ||
    kdf !== 'scrypt' ||
    cipher !== 'aes-256-gcm' ||
    !Number.isInteger(N) ||
    N < 2 ** 14 ||
    N > 2 ** 22 ||
    (N & (N - 1)) !== 0 ||
    r !== 8 ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > 4
  ) {
    throw new Error('the key file is sealed in a way this tool does not read');
  }
  return body;
};

/** The public half of a sealed key, read without the passphrase. */
export const sealedPublicPem = (text) =>
  createPublicKey({ key: Buffer.from(readSealed(text).public, 'base64'), format: 'der', type: 'spki' })
    .export({ type: 'spki', format: 'pem' })
    .toString();

/** The private key of a sealed key file. Throws on a wrong passphrase or a changed file. */
export const openKey = (text, passphrase) => {
  const body = readSealed(text);
  const publicDer = Buffer.from(body.public, 'base64');
  let der;
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      derive(String(passphrase), Buffer.from(body.salt, 'base64'), body),
      Buffer.from(body.iv, 'base64')
    );
    decipher.setAAD(Buffer.concat([Buffer.from(KEY_LABEL), publicDer]));
    decipher.setAuthTag(Buffer.from(body.tag, 'base64'));
    der = Buffer.concat([decipher.update(Buffer.from(body.data, 'base64')), decipher.final()]);
  } catch {
    throw new Error('the passphrase does not open the release key');
  }
  const key = toEd25519Private(createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }));
  if (!createPublicKey(key).export({ type: 'spki', format: 'der' }).equals(publicDer)) {
    throw new Error('the key file has been changed: its two halves do not belong together');
  }
  return key;
};

/** A key file in PKCS#8 under a passphrase, the way foxleague-agent keeps FOXSY's release key. */
export const isEncryptedPkcs8 = (text) => String(text).includes('-----BEGIN ENCRYPTED PRIVATE KEY-----');

/** The public half of a key file when it can be read without the passphrase, or null. */
export const keyFilePublicPem = (text) => {
  if (isSealedKey(text)) return sealedPublicPem(text);
  if (isEncryptedPkcs8(text)) return null;
  return createPublicKey(toEd25519Private(text)).export({ type: 'spki', format: 'pem' }).toString();
};

/**
 * The private key of a key file of any kind this tool reads, and only if it is
 * the key `publicPem` names. Throws on a wrong passphrase or another key.
 */
export const openKeyFile = (text, passphrase, publicPem) => {
  let key;
  if (isSealedKey(text)) {
    key = openKey(text, passphrase);
  } else if (isEncryptedPkcs8(text)) {
    let object;
    try {
      object = createPrivateKey({ key: String(text), format: 'pem', passphrase: String(passphrase ?? '') });
    } catch {
      throw new Error('the passphrase does not open the release key');
    }
    key = toEd25519Private(object);
  } else {
    key = toEd25519Private(text);
  }
  const ours = createPublicKey(key).export({ type: 'spki', format: 'der' });
  if (!ours.equals(ed25519Public(publicPem).export({ type: 'spki', format: 'der' }))) {
    throw new Error('this key is not the one release-key.pub holds');
  }
  return key;
};

/** A private key object, a sealed key file with its passphrase, or a plain PEM (a throwaway key). */
const ed25519Private = (key, passphrase) => {
  if (key instanceof KeyObject) return toEd25519Private(key);
  if (isSealedKey(key)) return openKey(key, passphrase);
  return toEd25519Private(passphrase ? { key, passphrase } : key);
};

const ed25519Public = (pem) => {
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the release key must be Ed25519');
  return key;
};

// What a signature covers: this line, then the manifest's bytes. The release key also signs foxleague-agent's
// updates (one key for FOXSY, 6 Dec 2026); with the line, a signature made for one can never pass as the
// other's, whatever either parser accepts (review of PR #34).
export const SIGNED_CONTEXT = 'mvxsafe release v1\n';
const signedBytes = (bytes) => Buffer.concat([Buffer.from(SIGNED_CONTEXT, 'utf8'), Buffer.from(bytes)]);

/** The signature of SIGNED_CONTEXT and the manifest's bytes, in base64. */
export const signManifest = (bytes, privateKey, passphrase) =>
  cryptoSign(null, signedBytes(bytes), ed25519Private(privateKey, passphrase)).toString('base64');

/** True only for an Ed25519 signature of SIGNED_CONTEXT and exactly these bytes by this key. */
export const verifyManifest = (bytes, signature, publicPem) => {
  try {
    const text = String(signature).trim();
    if (!/^[A-Za-z0-9+/]{86}==$/.test(text)) return false;
    return cryptoVerify(null, signedBytes(bytes), ed25519Public(publicPem), Buffer.from(text, 'base64'));
  } catch {
    return false;
  }
};

/** "SHA256:" and the sha256 of the key's DER form, in groups of four. */
export const keyFingerprint = (publicPem) => {
  const der = ed25519Public(publicPem).export({ type: 'spki', format: 'der' });
  const hex = createHash('sha256').update(der).digest('hex');
  return `SHA256:${hex.match(/.{4}/g).join(' ')}`;
};

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * The pages a visitor opens, one per route of the app (src/localConstants/routes): the server answers each with
 * index.html. A safe's page is asked with the zero address; any address takes the same path on the server.
 */
export const ENTRY_PAGES = Object.freeze([
  '/',
  '/safe/erd1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq6gq4hu',
  '/guide',
  '/create',
  '/unlock'
]);

/** Every file under `dir`, by its path with forward slashes, sorted, with its sha256. */
export const hashTree = (dir) => {
  const found = [];
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) found.push(full);
      else throw new Error(`${full} is neither a file nor a folder`);
    }
  };
  walk(dir);
  return Object.fromEntries(
    found
      .map((full) => [relative(dir, full).split(sep).join('/'), full])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([path, full]) => {
        if (!isSafePath(path)) throw new Error(`${path} is not a plain path`);
        if (!statSync(full).isFile()) throw new Error(`${path} is not a file`);
        return [path, sha256(readFileSync(full))];
      })
  );
};

/**
 * Asks the site for every file the release lists and returns what differs:
 * [{ path, why }], empty when the site serves the release exactly. A redirect
 * counts as a difference: the file must come from the site itself.
 */
export const compareSite = async (manifest, fetcher, site = manifest.site) => {
  const base = new URL(site);
  const problems = [];
  const check = async (path, expected, what = `${expected.slice(0, 12)}…`) => {
    const url = new URL(path, base);
    if (url.origin !== base.origin) {
      problems.push({ path, why: 'would be read from another host' });
      return;
    }
    try {
      const response = await fetcher(url.href, { redirect: 'manual', cache: 'no-store' });
      if (response.status !== 200) {
        problems.push({ path, why: `answered ${response.status}` });
        return;
      }
      const got = sha256(Buffer.from(await response.arrayBuffer()));
      if (got !== expected) problems.push({ path, why: `is ${got.slice(0, 12)}…, not ${what}` });
    } catch (error) {
      problems.push({ path, why: `could not be read: ${error?.message ?? error}` });
    }
  };
  for (const [path, expected] of Object.entries(manifest.files)) await check(path, expected);
  // Visitors open the pages, not /index.html: the server answers each with its own rules (index, try_files),
  // so each must be the released index.html too (review of PR #34).
  const entry = manifest.files['index.html'];
  for (const page of ENTRY_PAGES) await check(page, entry, `the released index.html (${entry.slice(0, 12)}…)`);
  return problems;
};
