# Releasing mvxsafe

For the maintainers. A release is a tag on `main` with three files on its GitHub release: the built
mainnet site as one archive, a manifest (`release.json`) that lists every file of that site with its
sha256, and the manifest's Ed25519 signature (`release.json.sig`). The public half of the key is
`release-key.pub` at the root of the repository.

Nobody installs mvxsafe: visitors load it from https://mvxsafe.io. So the release is a promise anyone
can check: `node scripts/release/verify.mjs` asks the site for every file the release lists and compares
them byte for byte. It needs Node 22 and a clone, nothing installed.

The tool is `scripts/release/release.mjs`. It runs on a maintainer's own computer, never in CI.

## The release key (once)

1. In your own terminal: `node scripts/release/release.mjs keygen`. It asks for a passphrase twice (at
   least 16 characters; five random words are good) and writes the private half to
   `~/.config/mvxsafe/release-key.pem`, readable only by you. The file holds it sealed with AES-256-GCM
   under a key that scrypt derives from the passphrase (N 2^18, r 8, p 1), so every guess at a copied file
   costs about 256 MiB and most of a second; its public half is kept in the clear. It refuses to replace a
   key that is already there.
2. The private half stays on that computer, with one offline backup. It never reaches GitHub, CI, a
   server, a chat or an AI session. Type the passphrase yourself, at every release.
3. The tool prints the public half and its fingerprint. The public half goes into `release-key.pub`, the
   fingerprint into the README and SECURITY.md, through a pull request like any other change.

## A release, step by step

1. **The commit.** It is on `main`, passed both checks, and is live: `./deploy.sh devnet`, then
   `./deploy.sh`, and the usual checks on both sites.
2. **The version.** In a pull request, set `version` in `package.json` to `X.Y.Z`: plain numbers, higher
   than every release before. Merge it and deploy it, so the live site is that commit.
3. **The tag.** Tag that commit `vX.Y.Z` and push the tag: `git tag vX.Y.Z <commit>` and
   `git push origin vX.Y.Z`. A tag is never moved or deleted afterwards.
4. **The notes.** Write a file, for example `notes.txt`, that says in plain words what is new: at most
   1,500 characters, for the people who use the site, not for developers.
5. **Build and sign.** `node scripts/release/release.mjs build X.Y.Z --notes notes.txt`. It builds the
   tag's mainnet site in a fresh checkout (`pnpm install --frozen-lockfile`, `pnpm build-mainnet`),
   writes the manifest, and only then asks for the passphrase and signs: the passphrase is not in memory
   while the build runs. Before the build it checks, from the key's public half, that the key is the one
   the tag holds. The files land in `~/mvxsafe-releases/vX.Y.Z/`,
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

## What the tools refuse, and why

| It refuses | Because |
|---|---|
| A version that is not plain `major.minor.patch` | Releases are compared as three numbers. |
| A tag that does not exist, is not on `origin/main`, or whose `package.json` holds another version | The release is the tag, as `main` holds it. |
| A tag without `release-key.pub` | Nobody could check that release. |
| A key other than the one the tag holds | The signature would not verify for anyone. |
| A key file sealed the old way (PKCS#8), and `--no-passphrase` for the real key | A copied key file must cost real work per guess. |
| A build whose `version.txt` is not the tag's commit and `mainnet` | It would not be the site the tag describes. |
| Output inside the repository | `deploy.sh` refuses a tree with stray files. |
| Notes that are empty or longer than 1,500 characters | They are read by the people who use the site. |
| A manifest with an unknown field, a path that is not plain, or no `index.html` or `version.txt` | A visitor's check must mean one thing only. |

## What a release does not cover

- The server's headers, the content policy among them: they live in nginx, not in the build. Read them
  with `curl -sI https://mvxsafe.io/`.
- A site that serves one visitor something else than another. Each visitor's check covers what that
  visitor was served.
- Wallets, the MultiversX API and the multisig contract itself.

## Rotating the key

Add the new public key in a pull request that replaces `release-key.pub`, with the new fingerprint in the
README and SECURITY.md, and say in the next release's notes that the key changed and why. Releases made
before keep verifying with the old key from their own tag: `node scripts/release/verify.mjs vX.Y.Z --key
<old key file>`. If the private key may have been read by someone else, rotate at once and say so publicly.
