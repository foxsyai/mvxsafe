// Checks that the site you use is a release the maintainers signed. Needs Node
// 22 or later and a clone of this repository, nothing installed:
//
//   node scripts/release/verify.mjs                 # the newest release against https://mvxsafe.io
//   node scripts/release/verify.mjs v1.0.0          # one release by its tag
//   node scripts/release/verify.mjs --dir <folder>  # release.json and its .sig from a folder
//   node scripts/release/verify.mjs --site <url>    # another copy of the site
//
// It checks the signature of release.json with the key in release-key.pub,
// then asks the site for every file the release lists and compares each one,
// byte for byte, by its sha256. It exits 0 only when all of them match.
//
// What it cannot check: the server's own headers (the content policy among
// them), which are not part of the build; and a site that serves you one thing
// and someone else another. Run it from your own connection.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ENTRY_PAGES,
  REPOSITORY,
  compareSite,
  keyFingerprint,
  parseManifest,
  parseVersion,
  verifyManifest
} from './manifest.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MAX_DOWNLOAD = 1 << 20;

const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const tag = args.find(
  (arg, at) => /^v\d+\.\d+\.\d+$/.test(arg) && !['--dir', '--site', '--key'].includes(args[at - 1])
);

const download = async (url) => {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > MAX_DOWNLOAD) throw new Error(`${url} is too large to be a release manifest`);
  return bytes;
};

const main = async () => {
  const keyFile = option('--key') ?? join(REPO, 'release-key.pub');
  let keyPem;
  try {
    keyPem = readFileSync(keyFile, 'utf8');
  } catch {
    throw new Error(`there is no release key at ${keyFile}: pull the newest main, or pass --key`);
  }
  const print = keyFingerprint(keyPem);
  console.log(`Release key: ${print}`);
  console.log('Compare it with the fingerprint in the README and SECURITY.md of github.com/foxsyai/mvxsafe.\n');

  let manifestRaw;
  let signature;
  const dir = option('--dir');
  if (dir) {
    manifestRaw = readFileSync(join(dir, 'release.json'));
    signature = readFileSync(join(dir, 'release.json.sig'), 'utf8');
  } else {
    const base = tag
      ? `https://github.com/${REPOSITORY}/releases/download/${tag}`
      : `https://github.com/${REPOSITORY}/releases/latest/download`;
    manifestRaw = await download(`${base}/release.json`);
    signature = new TextDecoder().decode(await download(`${base}/release.json.sig`));
  }

  if (!verifyManifest(manifestRaw, signature, keyPem)) {
    console.log('FAILED: release.json is not signed by this key. Do not trust it.');
    process.exit(1);
  }
  const manifest = parseManifest(manifestRaw);
  if (tag && `v${manifest.version}` !== tag) {
    console.log(`FAILED: the release under ${tag} says it is v${manifest.version}.`);
    process.exit(1);
  }
  console.log(`Signed release v${manifest.version}, commit ${manifest.commit}, published ${manifest.published}.`);
  // Which release is "latest" is chosen by whoever can edit the releases and an older release is signed as well
  // as a newer one. This clone's package.json holds the version main has reached (release.mjs signs a tag only
  // when its package.json holds that version): a "latest" below it fails, a release asked for below it is named
  // (X-d49af1fcc2).
  const reached = parseVersion(JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version);
  // A version that does not read as x.y.z would skip that check without a word (review of the merged fixes).
  if (!reached) {
    console.log(
      "FAILED: this clone's package.json holds no version of the form x.y.z, so whether the release is older " +
        'than the one main has reached cannot be checked. Pull the newest main.'
    );
    process.exit(1);
  }
  const signedAs = parseVersion(manifest.version);
  const first = signedAs ? signedAs.findIndex((part, at) => part !== reached[at]) : -1;
  if (first >= 0 && signedAs[first] < reached[first]) {
    const floor = reached.join('.');
    if (!tag && !dir) {
      console.log(
        `FAILED: GitHub names v${manifest.version} as the newest release, older than v${floor} in this clone's ` +
          `package.json. Newer releases may have been taken down or unmarked; v${floor} may also not be published yet.`
      );
      process.exit(1);
    }
    console.log(`Note: v${manifest.version} is older than v${floor}, which this clone's package.json holds.`);
  }

  const site = option('--site') ?? manifest.site;
  const count = Object.keys(manifest.files).length;
  console.log(`Asking ${site} for its ${count} files and the ${ENTRY_PAGES.length} pages a visitor opens...\n`);
  const problems = await compareSite(manifest, (url, init) => fetch(url, init), site);
  if (problems.length === 0) {
    console.log(
      `OK: ${site} serves exactly release v${manifest.version} (${manifest.commit.slice(0, 7)}), all ${count} files` +
        ` and the released index.html at every page.`
    );
    return;
  }
  for (const { path, why } of problems) console.log(`  ${path} ${why}`);
  try {
    // The site chooses this text: echo it only as "<commit> <network>", so no escape sequence it holds reaches
    // the terminal (one could clear the screen, forge an OK line and hide the FAILED line: F-a74325ae21).
    const said = (await (await fetch(new URL('version.txt', site), { redirect: 'manual' })).text()).trim();
    console.log(
      /^[0-9a-f]{40} [a-z]+$/.test(said)
        ? `\nThe site says it is "${said}".`
        : '\nThe site has no version.txt of the form "<commit> <network>".'
    );
  } catch {
    // Already reported above.
  }
  console.log(
    `FAILED: ${problems.length} of ${count} files and ${ENTRY_PAGES.length} pages differ from release v${manifest.version}.`
  );
  console.log('If the site is on a newer or older release, check that one by its tag.');
  process.exit(1);
};

main().catch((error) => {
  console.error(`FAILED: ${error?.message ?? error}`);
  process.exit(1);
});
