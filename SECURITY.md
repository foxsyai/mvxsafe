# Security

mvxsafe is the interface through which real multisig safes approve and move their funds, so a
vulnerability report matters more than anything else here.

## Reporting

Please report privately, never in a public issue:
[Report a vulnerability](https://github.com/foxsyai/mvxsafe/security/advisories/new) (the Security
tab of this repository, GitHub's private vulnerability reporting). Only the maintainers see it. Include
what an attacker can do and the steps or a test that shows it. We answer within a few days and credit
you if you wish.

Never send recovery words, a private key, a PEM or keystore file or a password, yours or anyone's. Nobody
from mvxsafe will ever ask for them. If one of yours may have leaked, move your own funds to a new wallet
and ask your board to replace your address on every safe you sit on.

## What is in scope

- The site in this repository, served at https://mvxsafe.io and https://devnet.mvxsafe.io. A
  sentence on a card that misleads a signer about what they approve counts.
- The multisig contract file it deploys from, `public/contracts/multisig.wasm`.
- The build and deploy tooling: `deploy.sh`, `scripts/` and `.github/`.

Above all: a way to make value leave a safe, or change its board, quorum or code, other than by an action
that a quorum of the current board signed and that is carried out as signed; and a way to make a signer
approve something other than what the page and the wallet showed.

A hole in the multisig contract itself is welcome here too, privately: mvxsafe cannot patch a deployed
contract, but it can warn and refuse. Not a security hole here: a bug of a wallet or of the MultiversX API
(tell their makers, and us if mvxsafe could warn about it), or what a quorum decides on purpose. For
those, [open an issue](https://github.com/foxsyai/mvxsafe/issues/new/choose).

## What has been reviewed

Adversarial audits run with an AI model, not by an outside firm: ten so far, from 7 October to
22 December 2026. Every finding they proved is fixed. The proofs of the findings in this repository's
code are the tests and scripts in `src/__audit__/`. What the last two audits (21 and 22 December 2026)
found in released versions is published, with the versions concerned, as
[security advisories](https://github.com/foxsyai/mvxsafe/security/advisories?state=published). None of
this is a promise that no bug remains.

The live site names its commit in `/version.txt` and in the footer: a clean build of that commit with
`pnpm install --frozen-lockfile` and `pnpm build-mainnet` gives the same files, which anyone can
compare. Every release is signed with the maintainers' Ed25519 key, fingerprint `SHA256:7495 86b5 53e1 20e4 b277 c639 fb86 0c62 688a e559 d5fb 9141 d68a 4816 1707 d05e` (the same key FOXSY's
foxleague-agent signs its updates with), and
`node scripts/release/verify.mjs` checks that the live site serves exactly a signed release
([docs/RELEASING.md](docs/RELEASING.md)).
