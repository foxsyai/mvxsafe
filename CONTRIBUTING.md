# Contributing to mvxsafe

Thank you for helping. mvxsafe is the interface through which real multisig safes approve and move their
funds, so a change is judged first by what it could do to a signer's decision, and only then by anything
else.

## Before you start

- **A security hole?** Never in an issue or a pull request: report it privately, as
  [SECURITY.md](SECURITY.md) explains.
- **A bug or an idea?** Open an [issue](https://github.com/foxsyai/mvxsafe/issues/new/choose) first for
  anything larger than a small fix, so we can agree on the approach before you spend time on it.
- **Never paste** recovery words, a private key, a PEM or keystore file, a password or a wallet's
  sign-in token into an issue, a pull request or a test. Addresses and transaction hashes are public and
  fine.

## Working on it

Requires Node 20 or later and pnpm.

```bash
pnpm install
pnpm start-devnet          # https://localhost:3000, against devnet (play money)
```

[AGENTS.md](AGENTS.md) maps the code and lists the rules; read it before a change to anything in
`src/multisig/` or `src/helpers/`. Devnet xEGLD for trying things comes from the
[devnet wallet's faucet](https://devnet-wallet.multiversx.com).

Before you push, run what CI runs:

```bash
pnpm copy-mainnet-config
npx eslint src --max-warnings 0
npx prettier --check src
npx tsc --noEmit
npx jest --silent
npx vite build
pnpm copy-devnet-config    # puts the generated config back
```

## What a pull request needs

- **One subject.** A fix, a feature or a cleanup, not all three.
- **A test that fails without your change and passes with it**, for every fix. For a feature, tests of
  what it shows a signer and of the transaction it builds, byte for byte.
- **Words a signer understands.** Anything on a card or a form is read by a board member about to sign
  for real money: plain sentences, no jargon, and never less than the transaction does.
- **No new host, script or tracker.** The site's content policy allows MultiversX's own hosts,
  WalletConnect and the MetaMask Snap's frame, and nothing else.

## How it is merged

Opening or updating a pull request starts nothing on its own. When it is a candidate to merge, a
maintainer adds the label `merge-check`. That starts two checks, which must both pass:

- **CI** (`mvxsafe/ci`): lint, format, types, the tests and the build.
- **An AI review** (`mvxsafe/review`): Claude Code reads the change, comments on what it finds and gives a
  verdict. A blocking finding keeps the pull request from merging.

A maintainer then reads it and merges. After a new commit, the label is removed and added again, since
GitHub starts the checks only when a label is added. A change to `.github/` or `scripts/ci/`, or to what
steers the AI reviewer (`CLAUDE.md`, `AGENTS.md`, `.claude/`, `.mcp.json` and the like in any folder;
`.npmrc`, `bunfig.toml` and `.env` files at the root), is checked by hand.

## Licence

mvxsafe is licensed GPL-3.0-or-later (see [LICENSE](LICENSE) and [NOTICE](NOTICE)). By opening a pull
request you agree that your contribution is licensed the same way.
