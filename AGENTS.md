# AGENTS.md — mvxsafe

Guidance for AI agents and people working on this repository.

## What it is

mvxsafe.io is a static web interface for the MultiversX multisig smart contract: read a safe, propose
actions, sign them and carry them out once the quorum is reached. There is no backend and no custody:
the browser reads the public MultiversX API and gateway, and the visitor's own wallet signs. React 18,
TypeScript, Vite, `@multiversx/sdk-dapp` 5.7 and `@multiversx/sdk-core` 15. It began as MultiversX's
template dApp; little of the template is left.

Real safes approve and move real money through it. Judge every change by one question: **could it make
value leave a safe, or control change, other than by an action that a quorum of the current board signed
knowing what it does, carried out exactly as signed?** A card that tells a signer less than the
transaction does is as bad as a missing quorum check.

## Commands

The package manager is **pnpm** (`pnpm-lock.yaml`); do not use npm or yarn.

```bash
pnpm install
pnpm start-devnet            # dev server at https://localhost:3000, against devnet (also start-mainnet)
pnpm build-mainnet           # copies the config, typechecks and builds ./build (also build-devnet)
pnpm test                    # jest; it stops at the first failure
pnpm test -- path/to/File.test.ts
npx eslint src --max-warnings 0
npx prettier --check src
npx tsc --noEmit
```

CI runs those checks with the mainnet config, plus `pnpm audit --prod --audit-level=high` and
`python3 scripts/ci/test_review_gate.py`. After `build-mainnet`, run `pnpm copy-devnet-config`, so that
nothing started later without a `start-*` script reads the mainnet config (`src/config/index.ts` is
generated and not in git). `pnpm lint` runs eslint with `--fix`.

## Network configuration

There is no `.env`. The network is chosen at build time by copying one of
`src/config/config.{devnet,testnet,mainnet}.ts` over `src/config/index.ts`; every `start-*` and `build-*`
script does it first. `index.ts` is generated: change the per-network files. `vite.config.ts` writes the
commit and the network into the bundle and into `/version.txt`, which `deploy.sh` checks.

## Map

- `src/multisig/legacyCalls.js` builds every transaction for the multisig build that most safes run (an
  older one: see the README). The devnet scripts import the same builders, so what is rehearsed is what
  ships.
- `src/multisig/describe.ts` writes the sentence a signer approves; `inspect.ts` runs the checks on a
  pending action; `reads.ts` reads a safe; `actions.ts`, `gas.js`, `wasmExports.ts`, `accountFacts.ts`.
- `src/multisig/network.ts` is the paced, cached queue for every read. Never call `api()` inside
  `cached()`: both queue, and the outer call can wait for ever on a slot the inner one needs.
- `src/multisig/vesting*.{js,ts}`: vestings created and cancelled from a safe through the mvxvest contract.
  `abiForm.ts`: contract calls typed from an ABI.
- `src/multisig/savedSafes.ts`, `addressBook.ts`: the only things the browser keeps (local storage).
- `src/helpers/signAndSendTransactions.ts` is the send path; `provenSignIn.ts` verifies the sign-in
  signature of every wallet; `settleTrackedTransactions.ts` settles the transaction toasts from the nodes.
- `src/components/Propose/*` are the forms, `src/components/Pending/*` the cards of pending actions and
  their checks. Pages: `Safes`, `Safe`, `Create`, `Guide`, `Unlock`.
- App code reaches `@multiversx/sdk-*` deep paths (`out/...`) through `src/lib/*`. Add what you need to
  the matching `lib/sdkDapp/*.ts` re-export and import it from `lib`. One exception so far:
  `src/helpers/signAndSendTransactions.ts` imports `setAccountNonce` directly. Tests may import deep
  paths to drive sdk-dapp's store.
- `src/abi/multisig-legacy.abi.json` is written by hand to match the deployed contract;
  `public/contracts/multisig.wasm` is the exact bytecode a new safe gets.
- `src/__audit__/` holds the proofs of earlier audit findings. Never weaken one to make it pass.
- `scripts/devnet/` rehearses on devnet with throwaway keys kept outside the repository;
  `scripts/capture/` takes the guide's pictures; `scripts/ops/` checks the live sites.
- Path aliases: `baseUrl` is `src`, so import `lib`, `config`, `multisig/...`, not `../../`.

## Rules

- A fix comes with a test that fails before it and passes after it.
- What would fail after the signatures is refused before them, and what cannot be read exactly is said in
  red rather than guessed.
- No new host without a matching change to the server's content policy, which is not in this repository.
  No analytics and no third-party scripts.
- Never commit a key, recovery words, a PEM or a token. Test keys live outside the repository.
- A change to `.github/` or `scripts/ci/`, or to what steers the AI reviewer (`CLAUDE.md`, `AGENTS.md`,
  `.claude/`, `.mcp.json` and the like: see the review workflow's hand-check step), is checked by hand by a
  maintainer.
- ESLint enforces sorted imports and exports, Prettier formatting and the React hooks rules.

## Testing

Unit tests are Jest with SWC in jsdom (`src/**/*.test.ts(x)`), set up in `src/setupTests.ts`.
`src/__audit__/display/` and `src/multisig/tests/contractsMock.ts` render a safe page from fixtures without
the network. `tests/` holds the template's Playwright suite, which CI does not run.
