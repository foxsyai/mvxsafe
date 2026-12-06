#!/usr/bin/env node
// OPS-03: deploy.sh ships ./build to the mainnet host without checking which
// network the bundle was built for.
//
// deploy.sh runs `pnpm build-$NETWORK` and then `rsync -a --delete build/ ...`.
// Between the two there is no look at what the build produced. With OPS-01
// (the copy of the network config races the build) a devnet bundle can sit in
// ./build after `pnpm build-mainnet`, and the script would put it on
// https://mvxsafe.io; the only check afterwards is that the site answers 200,
// which a devnet build does.
//
// This runs the real deploy.sh in a throwaway clone (lib/deployHarness.mjs:
// a local bare copy stands in for GitHub, so the git gates pass as on a clean
// laptop), with shims on PATH, so nothing leaves the machine: `pnpm` drops a
// devnet bundle into ./build (what the race, or a forgotten
// `pnpm build-devnet`, leaves there), `npx` skips lint and tests, `rsync` and
// `ssh` only record that they were called, `curl` answers 200. Exit 1 when
// deploy.sh calls rsync for the mainnet host with a bundle that is not a
// mainnet build (bug), 0 when it refuses (fixed).
//
// Until 6 Dec 2026 this ran deploy.sh in a folder that was no git repository,
// so deploy.sh stopped at its first git command and the proof could not fail.
//
//   node src/__audit__/ops/proofs/OPS-03-deploy-unverified.mjs
//   DEPLOY_SH=/path/to/fixed/deploy.sh node src/__audit__/ops/proofs/OPS-03-deploy-unverified.mjs   # expected: exit 0
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  indent,
  makeRepo,
  runDeploy
} from '../../oct21/ops/proofs/lib/deployHarness.mjs';

const repo = makeRepo({ deployScript: process.env.DEPLOY_SH });
let r;
try {
  // The bundle a devnet build leaves behind, with the same markers the real
  // one carries (see src/config/config.devnet.ts and src/multisig/network.ts),
  // outside the clone so that git sees nothing new in it.
  const devnet = join(repo.work, '..', 'devnet-build');
  mkdirSync(join(devnet, 'assets'), { recursive: true });
  writeFileSync(
    join(devnet, 'index.html'),
    '<!doctype html><script type="module" crossorigin src="/assets/index-DEVNET00.js"></script>'
  );
  writeFileSync(
    join(devnet, 'assets/index-DEVNET00.js'),
    'const API_URL=`https://devnet-template-api.multiversx.com`,environment=t$27.devnet,' +
      'API_BY_NETWORK={mainnet:`https://api.multiversx.com`,devnet:`https://devnet-api.multiversx.com`};\n'
  );
  r = runDeploy(repo.work, {
    network: 'mainnet',
    shims: {
      // Its version.txt says mainnet, as the config copied last would have it:
      // only the network compiled into the code tells.
      pnpm: `case "$*" in *build-*) rm -rf build && cp -r "${devnet}" build && echo "$(git rev-parse HEAD) mainnet" > build/version.txt;; esac\nexit 0`,
      npx: 'exit 0'
    }
  });
} finally {
  repo.cleanup();
}

console.log(`deploy.sh (mainnet) exit ${r.status}`);
console.log('--- deploy.sh said:\n' + indent(r.said));
console.log('--- commands it ran:\n' + indent(r.calls));

if (r.shipped) {
  console.log(
    '\nBUG (OPS-03): deploy.sh shipped a devnet bundle to mvxsafe.io without checking its network'
  );
  process.exit(1);
}
if (!r.said.some((l) => l.startsWith('Building'))) {
  console.log(
    '\nNOT REACHED: deploy.sh stopped before the build, so this says nothing about the check after it'
  );
  process.exit(1);
}
if (
  !r.said.some((l) => /REFUSING: the code in build\/ was compiled for/.test(l))
) {
  console.log(
    '\nREFUSED FOR ANOTHER REASON: deploy.sh did not ship it, but not because of the network compiled in'
  );
  process.exit(1);
}
console.log(
  '\nOK: deploy.sh refused to ship a bundle that is not a mainnet build'
);
