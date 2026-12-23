# mvxsafe

A multisig interface for MultiversX, at [mvxsafe.io](https://mvxsafe.io). It operates the
standard MultiversX multisig smart contract: read a safe, propose actions, sign them and carry
them out once the quorum is reached.

Built after xsafe.io stopped working, so that the owners of these safes keep a way in.

## What it is and what it is not

- **No backend and no database.** The browser reads the public MultiversX API directly.
- **No custody.** Keys stay in your wallet. The app builds transactions, your wallet signs them.
- **Addresses can carry names.** Either one you type with the pencil
  or the account's herotag, which the chain already knows. Names live in the browser and travel in the export file, because they
  are the only thing in this app a person authors.
- **Saved safes live in your browser.** Nothing is preloaded: anything you add
  is kept in local storage and goes nowhere else.
- **No analytics and no third party scripts.** The content policy on the server allows MultiversX's
  own hosts, WalletConnect and the MetaMask Snap's frame, nothing else (see [Deploying](#deploying)).

## State

Reading and acting. Connect a wallet (xPortal, the browser extension, the web wallet, a Ledger or, on
a computer, MetaMask) and, on a safe whose board you sit on, you can propose (tokens, EGLD, add or remove a member, change the quorum), sign, remove your signature, carry an action out once the quorum is reached and discard one. The whole cycle is proven end to end
on a test network, by a script that uses the same builders the app ships.

A safe can also act on contracts it owns: propose an upgrade from a source contract (and deploy
that source from the release's `.wasm`) or a call such as `setFee`, typed by hand or from the
contract's ABI. Every signer sees both code hashes, the shard check and the metadata in words before
signing; what would fail after the signatures is refused before them. Gas follows one rule, never
much more than needed: simulated where the network can, a measured budget where it cannot. All of
it, the figures and the devnet rehearsal with its transactions, is in
[docs/upgrade-and-calls.md](docs/upgrade-and-calls.md).

A safe can create vestings on [mvxvest](https://mvxvest.io) and cancel them. The safe is their creator,
so the cancel keys and every refund come to it. Each vesting is listed on the action, with its dates,
its amounts and the fees, before anyone signs. The rules, the gas and the devnet runs are in
[docs/vestings-from-a-safe.md](docs/vestings-from-a-safe.md).

A new safe can be created from the interface too: the wallet signs the deployment and then a
second transaction that hands the safe to itself. The guide at /guide walks through all of it
with pictures of the live devnet site, taken by `scripts/capture/guide.mjs` with throwaway keys.

## Check the site you use

Every release is signed by the maintainers. With Node 22 or later and a clone of this repository, nothing
to install:

```bash
node scripts/release/verify.mjs
```

It checks the signature of the newest release with the key in `release-key.pub`, then asks
https://mvxsafe.io for every file of that release and compares each one, byte for byte, and for each page
a visitor opens, which must be the released `index.html`. It ends with `OK` only if the site serves
exactly what was signed. The key's fingerprint, which the script prints, is

```
SHA256:7495 86b5 53e1 20e4 b277 c639 fb86 0c62 688a e559 d5fb 9141 d68a 4816 1707 d05e
```

It is FOXSY's one release key: the same key signs the updates of
[foxleague-agent](https://github.com/foxsyai/foxleague-agent/blob/main/src/update/keys.ts), whose installed agents check every update against it. The footer of every page also names the commit it was
built from, and a clean build of that commit gives the same files. How a release is made:
[docs/RELEASING.md](docs/RELEASING.md).

## The contracts and why the SDK's multisig helper is not used

Most multisigs deployed before 2025 run an **older multisig build**.
Read out of the deployed bytecode, its endpoints are: `deposit`, `sign`, `unsign`,
`performAction`, `discardAction`, `proposeAddBoardMember`, `proposeAddProposer`,
`proposeRemoveUser`, `proposeChangeQuorum`, `proposeTransferExecute`, `proposeAsyncCall`,
`proposeSCDeployFromSource`, `proposeSCUpgradeFromSource`, plus views. There is **no** `proposeTransferExecuteEsdt`.
There are no groups or batches either.

That has three consequences, each found the hard way on a test network against a copy of that
exact bytecode (6 October 2026):

1. **`MultisigController` from the SDK builds for a newer contract.** Its propose calls carry an
   extra gas argument, which shifts everything along: a token transfer ends up with an empty
   endpoint name and `ESDTTransfer` sitting in the argument list. The proposal is accepted and
   then fails at perform, after signatures have been collected. We build the transactions
   ourselves in `src/multisig/legacyCalls.js`.
2. **The SDK's multisig ABI cannot decode a pending action here** and throws while reading one.
   `src/abi/multisig-legacy.abi.json` is written by hand to match the deployed contract.
3. **Tokens leave the safe as an async call** that spells out `ESDTTransfer`, the token and the
   amount. There is no ESDT-specific endpoint to use.

Both the app and the network test import the same builders, so what is proven is what ships.

## Running it

Requires Node 20+ and pnpm.

```bash
pnpm install
pnpm start-mainnet      # https://localhost:3000, reads mainnet
pnpm build-mainnet      # static build into ./build
```

The network is chosen at build time: each `copy-*-config` script copies
`src/config/config.<network>.ts` over `src/config/index.ts`.

## Deploying

```bash
./deploy.sh             # mainnet -> https://mvxsafe.io
```

Static, served by nginx on the websites droplet from `/srv/mvxsafe/mvxsafe.io` (devnet:
`/srv/mvxsafe/devnet.mvxsafe.io`), with a Let's Encrypt certificate that renews itself. `deploy.sh`
uploads as `mvxsafe`, an account that can do nothing but rsync into one of those folders: each site
has its own key (`~/.ssh/mvxsafe_deploy_mainnet`, `~/.ssh/mvxsafe_deploy_devnet`), bound on the
server to its folder, and `/srv/mvxsafe` belongs to root, so no other site's deploy can write or swap
them. The vhost is `/etc/nginx/sites-available/mvxsafe.io` and sets HSTS, `X-Frame-Options: DENY` and
a content policy allowing only MultiversX's own hosts (API, gateway, websocket, web wallet),
WalletConnect and the MetaMask Snap's frame, with no workers (`worker-src 'none'`). **If the app
ever needs a new host, that policy must allow it or the browser blocks the call.** Nine other sites share that nginx; a backup from before this site existed is at
`/root/nginx-backup-20261006.tgz`.

## Built on

[mx-template-dapp](https://github.com/multiversx/mx-template-dapp) (official, current) plus the
multisig layer in `@multiversx/sdk-core`. The older
[mx-multisig-dapp](https://github.com/multiversx/mx-multisig-dapp) was rejected as a base: last
commit April 2022, WalletConnect v1 which was switched off in 2023, deprecated dependencies and
two imports that were never published. The template's own README is kept at
`docs/template-README.md`.

Pin `@multiversx/sdk-core` to 15.x: `sdk-dapp` 5.7 does not accept 16.
The multisig API is identical in both.

## Credits

- **xSafe**, built by ValidBlocks, was the interface for MultiversX multisig safes until its site,
  xsafe.io, went offline. mvxsafe was written so that their boards keep a way in. It shares no code with
  xSafe; it operates the same MultiversX contract. A safe on the build described above can act here; one
  on other code is shown, with every action held.
- **MultiversX** wrote the multisig contract ([mx-contracts-rs](https://github.com/multiversx/mx-contracts-rs))
  and the template dApp this app started from.

## Contributing

Issues and pull requests are welcome: [CONTRIBUTING.md](CONTRIBUTING.md) says how, and what a change
needs. A security hole is reported privately, never in an issue: [SECURITY.md](SECURITY.md).

## Licence

GPL-3.0-or-later, inherited from the template: [LICENSE](LICENSE) and [NOTICE](NOTICE).
