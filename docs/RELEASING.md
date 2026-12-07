# Releasing mvxsafe

For the maintainers. A release is a tag on `main` with three files on its GitHub release: the built
mainnet site as one archive, a manifest (`release.json`) that lists every file of that site with its
sha256, and the manifest's Ed25519 signature (`release.json.sig`). The public half of the key is
`release-key.pub` at the root of the repository.

Nobody installs mvxsafe: visitors load it from https://mvxsafe.io. So the release is a promise anyone
can check: `node scripts/release/verify.mjs` asks the site for every file the release lists and compares
them byte for byte, then asks for each page a visitor opens (`/`, a safe's page, `/guide`, `/create`,
`/unlock`), which must be the released `index.html` too. It needs Node 22 and a clone, nothing installed.

The tool is `scripts/release/release.mjs`. It runs on a maintainer's own computer, never in CI, from a
clean checkout of `main` at the tag. It opens the release key, so it refuses to go on when
`scripts/release/` or `package.json` is not as the tag holds it, before the build and again after it (the
build's dependencies run as you). Code that is already changed when it starts can skip that check, so
never run the tool from a branch, or from a checkout you have not read.

## The release key

FOXSY signs all its projects with one key (decided 6 December 2026): the Ed25519 key foxleague-agent
made on 20 November 2026, whose installed agents check every update against it. Its public half is in
foxleague-agent's [`src/update/keys.ts`](https://github.com/foxsyai/foxleague-agent/blob/main/src/update/keys.ts) and, byte for byte the same, in `release-key.pub`
here. Fingerprint:

```
SHA256:7495 86b5 53e1 20e4 b277 c639 fb86 0c62 688a e559 d5fb 9141 d68a 4816 1707 d05e
```

- The private half is where foxleague-agent made it, `~/.config/foxleague-agent/release-key.pem`, on the
  owner's computer, readable only by them, with one offline backup. It never reaches GitHub, CI, a
  server, a chat or an AI session. `release.mjs build` reads it there unless `--key` names another file.
- That file is PKCS#8 under a passphrase, as foxleague-agent writes it, and it is read as it is. Its
  public half shows only once the passphrase opens it, so the check that it is the tag's key runs after
  the build, before anything is signed.
- Type the passphrase yourself, at every release.
- What it signs is the line `mvxsafe release v1` and a newline, then the bytes of `release.json`. The key
  also signs foxleague-agent's updates; with that line, a signature made for one can never pass as the
  other's, whatever either program's parser accepts.

`node scripts/release/release.mjs keygen` makes a new key, for a rotation or a fork: at least 16
characters of passphrase, the private half sealed with AES-256-GCM under a key that scrypt derives from
it (N 2^18, r 8, p 1), in `~/.config/mvxsafe/release-key.pem`. It refuses to replace a key that is
already there.

## A release, step by step

1. **The commit.** It is on `main`, passed both checks, and is live: `./deploy.sh devnet`, then
   `./deploy.sh`, and the usual checks on both sites.
2. **The version.** In a pull request, set `version` in `package.json` to `X.Y.Z`: plain numbers, higher
   than every release before. Merge it and deploy it, so the live site is that commit.
3. **The tag.** Tag that commit `vX.Y.Z` and push the tag: `git tag vX.Y.Z <commit>` and
   `git push origin vX.Y.Z`. A tag is never moved or deleted afterwards.
4. **The notes.** Write a file, for example `notes.txt`, that says in plain words what is new: at most
   1,500 characters, for the people who use the site, not for developers.
5. **Build and sign.** With Node.js 22, the version CI tests on: `node --version` says v22. Then
   `node scripts/release/release.mjs build X.Y.Z --notes notes.txt`. It builds the
   tag's mainnet site in a fresh checkout (`pnpm install --frozen-lockfile`, `pnpm build-mainnet`),
   writes the manifest, and only then asks for the passphrase and signs: the passphrase is not in memory
   while the build runs. It checks that the key is the one the tag holds before it signs (before the
   build already, for a key file whose public half is in the clear). The files land in `~/mvxsafe-releases/vX.Y.Z/`,
   outside the repository, since `deploy.sh` refuses a tree with stray files.
6. **Check it against the live site.** `node scripts/release/verify.mjs --dir ~/mvxsafe-releases/vX.Y.Z`
   must end with `OK`. If files differ, do not publish: either the site is not on that commit, or the
   build is not reproducible from the tag, and that has to be understood first.
7. **Publish.** Run the `gh release create` line the tool printed, with exactly the three files it names.
   Publish it as the latest release, not as a draft or a pre-release: `verify.mjs` reads
   `releases/latest/download/` when no tag is given.
8. **Check from a clean clone.** `node scripts/release/verify.mjs` with no option ends with `OK`.

Every deploy to mainnet after that should be a release too: a site that no release matches makes
`verify.mjs` fail for every visitor who runs it.

The release watch (`.github/workflows/release-watch.yml`) runs that check every day at 06:41 UTC. It
also checks the redirects and the certificates, and opens an issue when something fails. So a deploy
without a release shows up the next morning: publish on the day of the deploy, before 06:41 UTC, or
close the issue once the release is out.

## What the tools refuse, and why

| It refuses | Because |
|---|---|
| A version that is not plain `major.minor.patch` | Releases are compared as three numbers. |
| A tag that does not exist, is not on `origin/main`, or whose `package.json` holds another version | The release is the tag, as `main` holds it. |
| A tag without `release-key.pub` | Nobody could check that release. |
| A release tool (`scripts/release/`, `package.json`) that is not as the tag holds it, before the build or after it | The tool opens the key that also signs foxleague-agent's updates. |
| A key other than the one the tag holds | The signature would not verify for anyone. |
| A passphrase that does not open the key file, and `keygen --no-passphrase` for a real key | A copied key file must cost work per guess. |
| A build whose `version.txt` is not the tag's commit and `mainnet` | It would not be the site the tag describes. |
| Output inside the repository | `deploy.sh` refuses a tree with stray files. |
| Notes that are empty or longer than 1,500 characters | They are read by the people who use the site. |
| A manifest with an unknown field, a path that is not plain, or no `index.html` or `version.txt` | A visitor's check must mean one thing only. |
| (`verify.mjs`) A page a visitor opens that is not the released `index.html` | Visitors open `/` and the app's pages, not `/index.html`. |

## What a release does not cover

- The server's headers, the content policy among them: they live in nginx, not in the build. Read them
  with `curl -sI https://mvxsafe.io/`.
- A site that serves one visitor something else than another. Each visitor's check covers what that
  visitor was served.
- Wallets, the MultiversX API and the multisig contract itself.

## Rotating the key

The key is shared with foxleague-agent: rotate it in both projects together. Add the new public key in a pull request that replaces `release-key.pub`, with the new fingerprint in the
README and SECURITY.md, and say in the next release's notes that the key changed and why. Releases made
before keep verifying with the old key from their own tag: `node scripts/release/verify.mjs vX.Y.Z --key
<old key file>`. If the private key may have been read by someone else, rotate at once and say so publicly.
