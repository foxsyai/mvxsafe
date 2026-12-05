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
  createHash,
  createPrivateKey,
  createPublicKey,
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

const ed25519Private = (pem, passphrase) => {
  const key = createPrivateKey(passphrase ? { key: pem, passphrase } : pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the release key must be Ed25519');
  return key;
};

const ed25519Public = (pem) => {
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the release key must be Ed25519');
  return key;
};

/** The signature of the manifest's bytes, in base64. */
export const signManifest = (bytes, privatePem, passphrase) =>
  cryptoSign(null, Buffer.from(bytes), ed25519Private(privatePem, passphrase)).toString('base64');

/** True only for an Ed25519 signature of exactly these bytes by this key. */
export const verifyManifest = (bytes, signature, publicPem) => {
  try {
    const text = String(signature).trim();
    if (!/^[A-Za-z0-9+/]{86}==$/.test(text)) return false;
    return cryptoVerify(null, Buffer.from(bytes), ed25519Public(publicPem), Buffer.from(text, 'base64'));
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
  for (const [path, expected] of Object.entries(manifest.files)) {
    const url = new URL(path, base);
    if (url.origin !== base.origin) {
      problems.push({ path, why: 'would be read from another host' });
      continue;
    }
    try {
      const response = await fetcher(url.href, { redirect: 'manual', cache: 'no-store' });
      if (response.status !== 200) {
        problems.push({ path, why: `answered ${response.status}` });
        continue;
      }
      const got = sha256(Buffer.from(await response.arrayBuffer()));
      if (got !== expected) problems.push({ path, why: `is ${got.slice(0, 12)}…, not ${expected.slice(0, 12)}…` });
    } catch (error) {
      problems.push({ path, why: `could not be read: ${error?.message ?? error}` });
    }
  }
  return problems;
};
