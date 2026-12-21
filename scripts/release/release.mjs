// The maintainers' side of a signed release (docs/RELEASING.md). Run on a
// maintainer's own computer, never in CI:
//
//   node scripts/release/release.mjs build <version> --notes <file> [--key <file>] [--out <dir>]
//       builds the mainnet site from the tag v<version> in a clean checkout,
//       lists every file with its sha256 in release.json, signs it and packs the
//       site. The three files land in <dir> (default ~/mvxsafe-releases/v<version>),
//       outside the repository, since deploy.sh refuses a tree with stray files.
//       The key is FOXSY's one release key, by default where foxleague-agent
//       keeps it (~/.config/foxleague-agent/release-key.pem).
//
//   node scripts/release/release.mjs keygen [--key <file>]
//       makes a new key, for a rotation or a fork. The private half goes to
//       <file> (default ~/.config/mvxsafe/release-key.pem, readable only by
//       you), sealed under a passphrase with scrypt, and is never printed. The
//       public half is printed: it goes into release-key.pub. (--no-passphrase
//       makes a throwaway key for trying the tool, and only with --key elsewhere.)
//
// The private key never leaves the machine and never goes to GitHub.

import { execFileSync } from 'node:child_process';
import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  MAX_NOTES_CHARS,
  MIN_PASSPHRASE,
  REPOSITORY,
  RELEASE_NAME,
  RELEASE_NETWORK,
  RELEASE_SITE,
  archiveName,
  hashTree,
  isEncryptedPkcs8,
  isSealedKey,
  keyFilePublicPem,
  keyFingerprint,
  manifestBytes,
  openKeyFile,
  parseManifest,
  parseVersion,
  sealKey,
  sha256,
  signManifest,
  verifyManifest
} from './manifest.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** FOXSY's one release key (6 Dec 2026), where foxleague-agent made it on 20 Nov 2026. */
export const DEFAULT_KEY_FILE = join(homedir(), '.config', 'foxleague-agent', 'release-key.pem');
/** Where keygen puts a new key. */
export const NEW_KEY_FILE = join(homedir(), '.config', 'mvxsafe', 'release-key.pem');

// Replace refs off: with them, git would read another commit, tree or file for the tag's, and the build's
// dependencies run as the user who can write them (F-3719e25be0).
const git = (args, cwd = REPO) =>
  execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 << 20,
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' }
  }).trim();

const run = (command, args, cwd) =>
  execFileSync(command, args, { cwd, stdio: 'inherit', env: { ...process.env, CI: 'true' } });

/** A line typed with no echo, for the passphrase. */
const askHidden = (question) =>
  new Promise((done, failed) => {
    if (!process.stdin.isTTY) {
      failed(new Error('type the passphrase in a terminal'));
      return;
    }
    const prompt = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    prompt._writeToOutput = (text) => {
      if (text.startsWith(question)) process.stdout.write(question);
    };
    // ^C at the prompt stops the run, and the build's clean-up still runs.
    prompt.on('SIGINT', () => {
      prompt.close();
      process.stdout.write('\n');
      failed(new Error('interrupted'));
    });
    prompt.question(question, (answer) => {
      prompt.close();
      process.stdout.write('\n');
      done(answer);
    });
  });

const spkiPem = (key) => createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString();

const keygen = async (options) => {
  const file = resolve(options.key ?? NEW_KEY_FILE);
  if (existsSync(file)) {
    throw new Error(`${file} already exists: a release key is made once. Move it away first if you really mean to replace it.`);
  }
  if (options.noPassphrase && [NEW_KEY_FILE, DEFAULT_KEY_FILE].map((f) => resolve(f)).includes(file)) {
    throw new Error('the release key always has a passphrase: --no-passphrase is for a throwaway key, with --key elsewhere');
  }
  let passphrase;
  if (!options.noPassphrase) {
    passphrase = await askHidden(
      `A passphrase for the release key, asked at every release (at least ${MIN_PASSPHRASE} characters; five random words are good): `
    );
    if (passphrase.length < MIN_PASSPHRASE) throw new Error(`use at least ${MIN_PASSPHRASE} characters`);
    if ((await askHidden('Again: ')) !== passphrase) throw new Error('the two do not match');
  }
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  if (passphrase) console.log('Sealing the key (scrypt, about a second)...');
  const keyText = passphrase
    ? sealKey(privateKey, passphrase)
    : privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, keyText, { mode: 0o600, flag: 'wx' });
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  console.log(`The private key is in ${file}, readable only by you. Keep one offline backup.`);
  console.log('Never put it on GitHub, in CI, on a server, in a chat or in an AI session.\n');
  console.log('The public key, for release-key.pub at the root of the repository:\n');
  console.log(publicPem);
  console.log(`Its fingerprint, for the README and SECURITY.md: ${keyFingerprint(publicPem)}`);
};

/** The tag's commit, checked against everything a release must be. */
const checkTag = (version) => {
  const tag = `v${version}`;
  let commit;
  try {
    commit = git(['rev-parse', '--verify', `${tag}^{commit}`]);
  } catch {
    throw new Error(`there is no tag ${tag}: tag the commit that is live, then push the tag`);
  }
  git(['fetch', '-q', 'origin', 'main']);
  try {
    git(['merge-base', '--is-ancestor', commit, 'origin/main']);
  } catch {
    throw new Error(`${tag} (${commit.slice(0, 7)}) is not on origin/main`);
  }
  const pkg = JSON.parse(git(['show', `${tag}:package.json`]));
  if (pkg.version !== version) {
    throw new Error(`${tag} holds version ${pkg.version} in its package.json, not ${version}`);
  }
  let keyPem;
  try {
    keyPem = git(['show', `${tag}:release-key.pub`]) + '\n';
  } catch {
    throw new Error(`${tag} holds no release-key.pub: nobody could check this release`);
  }
  const time = Number(git(['show', '-s', '--format=%ct', commit]));
  return { tag, commit, keyPem, time };
};

/**
 * The release tool itself must be the one the tag holds: it opens the release key, which also signs
 * foxleague-agent's updates (review of PR #34). Checked before anything else, against a branch or a dirty tree
 * left checked out by mistake, and again after the build, whose dependencies run as the same user and could
 * rewrite the tool for the next release. Code that is already rewritten when it starts can skip this check
 * too: run the tool from a clean checkout of main (docs/RELEASING.md).
 */
const TOOL_PATHS = ['scripts/release', 'package.json'];
// The tag is named in the messages; `commit` is what checkTag resolved it to, once, so moving the tag after
// that changes nothing here (F-3719e25be0).
const checkTool = (tag, commit, when) => {
  const stray = git(['status', '--porcelain', '--untracked-files=all', '--ignored=matching', '--', ...TOOL_PATHS]);
  let differs = Boolean(stray);
  try {
    git(['diff', '--quiet', commit, '--', ...TOOL_PATHS]);
    // Both commands above compare the index for a file flagged skip-worktree or assume-unchanged, whatever
    // its bytes on disk, and the build runs as the user who can set those flags (F-3719e25be0). So every file
    // the commit holds there must be a plain file on disk, under real folders (a link hashes as what it points
    // to), and its bytes must hash to the commit's blob; a missing file throws.
    const held = git(['ls-tree', '-r', '--full-tree', commit, '--', ...TOOL_PATHS])
      .split('\n')
      .map((line) => line.match(/^100(?:644|755) blob ([0-9a-f]+)\t(.+)$/));
    if (held.length === 0 || held.some((entry) => !entry)) differs = true;
    else {
      for (const [, , path] of held) {
        const parts = path.split('/');
        parts.forEach((_, at) => {
          const stat = lstatSync(join(REPO, ...parts.slice(0, at + 1)));
          if (at < parts.length - 1 ? !stat.isDirectory() : !stat.isFile()) differs = true;
        });
      }
      const onDisk = git(['hash-object', '--no-filters', '--', ...held.map((entry) => entry[2])]).split('\n');
      if (onDisk.join('\n') !== held.map((entry) => entry[1]).join('\n')) differs = true;
    }
  } catch {
    differs = true;
  }
  if (differs) {
    throw new Error(
      `${when}, the release tool (${TOOL_PATHS.join(', ')}) is not as ${tag} holds it: ` +
        'run it from a clean checkout of main at that tag'
    );
  }
};

/** Builds the mainnet site of `commit` in a fresh checkout and returns the folder of the build. */
const buildSite = (commit, work) => {
  const tree = join(work, 'tree');
  git(['worktree', 'add', '--detach', tree, commit]);
  run('pnpm', ['install', '--frozen-lockfile'], tree);
  run('pnpm', ['build-mainnet'], tree);
  const build = join(tree, 'build');
  const said = readFileSync(join(build, 'version.txt'), 'utf8');
  if (said !== `${commit} ${RELEASE_NETWORK}\n`) {
    throw new Error(`the build says it is "${said.trim()}", not ${commit} ${RELEASE_NETWORK}`);
  }
  return { tree, build };
};

/** The site as one archive whose bytes depend only on its files and the commit's time. */
const packSite = (build, time, out, work) => {
  const tar = join(work, 'site.tar');
  execFileSync('tar', [
    '--sort=name',
    `--mtime=@${time}`,
    '--owner=0',
    '--group=0',
    '--numeric-owner',
    '--format=gnu',
    '-C',
    build,
    '-cf',
    tar,
    '.'
  ]);
  const gz = gzipSync(readFileSync(tar), { level: 9 });
  writeFileSync(out, gz);
  return { sha256: sha256(gz), size: statSync(out).size };
};

const build = async (version, options) => {
  if (!parseVersion(version)) throw new Error('the version must be plain: major.minor.patch');
  if (!options.notes) throw new Error('say what is new: --notes <file>');
  const notes = readFileSync(options.notes, 'utf8').trim();
  if (!notes) throw new Error('the release notes are empty');
  if (notes.length > MAX_NOTES_CHARS) throw new Error(`the release notes are longer than ${MAX_NOTES_CHARS} characters`);

  const { tag, commit, keyPem, time } = checkTag(version);
  checkTool(tag, commit, 'before the build');
  const keyFile = resolve(options.key ?? DEFAULT_KEY_FILE);
  const keyText = readFileSync(keyFile, 'utf8');
  // Checked before the build, from the public half; the passphrase is asked
  // only after the build, so it is not in memory while the build runs. A
  // PKCS#8 file shows its public half only once opened: checked after.
  const knownPublic = keyFilePublicPem(keyText);
  if (knownPublic !== null && knownPublic !== spkiPem(keyPem)) {
    throw new Error(`this key is not the one ${tag} holds in release-key.pub`);
  }
  if (knownPublic === null) {
    console.log('The key file shows its public half only once the passphrase opens it: it is checked after the build.');
  } else if (!isSealedKey(keyText)) {
    console.log('Warning: this key file has no passphrase. Anyone who copies it can sign releases.');
  }

  const out = resolve(options.out ?? join(homedir(), 'mvxsafe-releases', tag));
  if (out === REPO || out.startsWith(REPO + '/')) {
    throw new Error('write the release outside the repository: deploy.sh refuses a tree with stray files');
  }
  mkdirSync(out, { recursive: true });

  const work = mkdtempSync(join(tmpdir(), 'mvxsafe-release-'));
  let tree;
  const cleanUp = () => {
    try {
      if (tree) git(['worktree', 'remove', '--force', tree]);
    } catch {
      // Removed below with the folder; `git worktree prune` forgets it.
    }
    rmSync(work, { recursive: true, force: true });
    try {
      git(['worktree', 'prune']);
    } catch {
      // Nothing to forget.
    }
  };
  const interrupted = () => {
    cleanUp();
    process.exit(130);
  };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  try {
    const built = buildSite(commit, work);
    tree = built.tree;
    const files = hashTree(built.build);
    const archive = join(out, archiveName(version));
    const packed = packSite(built.build, time, archive, work);
    const manifest = {
      name: RELEASE_NAME,
      version,
      commit,
      network: RELEASE_NETWORK,
      site: RELEASE_SITE,
      archive: { name: archiveName(version), ...packed },
      files,
      published: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
      notes
    };
    const bytes = manifestBytes(manifest);
    parseManifest(bytes);
    checkTool(tag, commit, 'after the build');
    const locked = isSealedKey(keyText) || isEncryptedPkcs8(keyText);
    const passphrase = locked ? await askHidden('The release key passphrase: ') : undefined;
    let privateKey;
    try {
      privateKey = openKeyFile(keyText, passphrase, keyPem);
    } catch (error) {
      throw new Error(String(error?.message ?? error).replace('release-key.pub', `release-key.pub of ${tag}`));
    }
    const signature = signManifest(bytes, privateKey);
    if (!verifyManifest(bytes, signature, keyPem)) throw new Error('the signature does not verify with release-key.pub');
    writeFileSync(join(out, 'release.json'), bytes);
    writeFileSync(join(out, 'release.json.sig'), signature + '\n');
    writeFileSync(join(out, 'notes.txt'), notes + '\n');
    console.log(`\n${tag} (${commit.slice(0, 7)}): ${Object.keys(files).length} files, signed by ${keyFingerprint(keyPem)}.`);
    console.log(`In ${out}. Check it against the live site before publishing:\n`);
    console.log(`  node scripts/release/verify.mjs --dir ${out}\n`);
    console.log('Then publish it:\n');
    console.log(
      `  gh release create ${tag} --repo ${REPOSITORY} --title ${tag} --notes-file ${join(out, 'notes.txt')} --verify-tag \\\n` +
        `    ${archive} ${join(out, 'release.json')} ${join(out, 'release.json.sig')}`
    );
  } finally {
    process.removeListener('SIGINT', interrupted);
    process.removeListener('SIGTERM', interrupted);
    cleanUp();
  }
};

const main = async () => {
  const [command, ...rest] = process.argv.slice(2);
  const option = (name) => {
    const at = rest.indexOf(name);
    return at >= 0 ? rest[at + 1] : undefined;
  };
  if (command === 'keygen') {
    await keygen({ key: option('--key'), noPassphrase: rest.includes('--no-passphrase') });
  } else if (command === 'build' && rest[0] && !rest[0].startsWith('--')) {
    await build(rest[0], { notes: option('--notes'), key: option('--key'), out: option('--out') });
  } else {
    console.log('node scripts/release/release.mjs keygen [--key <file>]');
    console.log('node scripts/release/release.mjs build <version> --notes <file> [--key <file>] [--out <dir>]');
    process.exit(2);
  }
};

main().catch((error) => {
  console.error(`REFUSING: ${error?.message ?? error}`);
  process.exit(1);
});
