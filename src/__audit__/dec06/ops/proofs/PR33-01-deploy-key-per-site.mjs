#!/usr/bin/env node
// PR33-01 (review of PR #33, 6 Dec 2026): since mvxsafe uploads as an account
// whose keys are each bound to one site's folder, the key, not the network
// given to deploy.sh, decides where a build lands. The first version took one
// DEPLOY_KEY for both sites: left set for a devnet deploy, it sent the next
// mainnet build to devnet.mvxsafe.io, or the reverse.
//
// The real deploy.sh in a throwaway clone (lib/deployHarness.mjs), real builds,
// rsync and ssh only recorded, the ssh command rsync was given included:
//
//   1. a DEPLOY_KEY in the shell: refused, nothing shipped;
//   2. devnet, its variable naming a file that is not there: refused;
//   3. devnet, its variable unset, only mainnet's key in ~/.ssh: refused;
//   4. devnet, its variable unset, mainnet's variable set: refused (a script
//      that fell back to mainnet's key would put a devnet build on
//      mvxsafe.io);
//   5. control, mainnet: ships with mainnet's key;
//   6. control, devnet: ships with devnet's key;
//   7. mainnet, its variable unset, devnet's set: ships with the key in
//      ~/.ssh, never devnet's (the mirror of case 4).
//
// Cases 3, 4 and 7 run with a HOME of their own, whose .ssh holds only
// mvxsafe_deploy_mainnet; corepack keeps its own cache, so pnpm is not fetched
// again.
//
// Exit 1 while any case goes the wrong way.
//
//   FAST=1 node src/__audit__/dec06/ops/proofs/PR33-01-deploy-key-per-site.mjs
//   DEPLOY_SH=/path/to/deploy.sh FAST=1 node ...   # another copy of the script
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  indent,
  makeRepo,
  runDeploy
} from '../../../oct21/ops/proofs/lib/deployHarness.mjs';

const repo = makeRepo({ deployScript: process.env.DEPLOY_SH });
const log = join(repo.work, '..', 'calls.log');
const mainKey = join(repo.work, '..', 'key-mainnet');
const devKey = join(repo.work, '..', 'key-devnet');
writeFileSync(mainKey, 'stand-in for the mainnet key\n');
writeFileSync(devKey, 'stand-in for the devnet key\n');
const keys = { DEPLOY_KEY_MAINNET: mainKey, DEPLOY_KEY_DEVNET: devKey };
const home = join(repo.work, '..', 'home');
mkdirSync(join(home, '.ssh'), { recursive: true });
const homeKey = join(home, '.ssh', 'mvxsafe_deploy_mainnet');
writeFileSync(homeKey, 'stand-in for the mainnet key in ~/.ssh\n');
const ownHome = {
  HOME: home,
  COREPACK_HOME:
    process.env.COREPACK_HOME ?? join(homedir(), '.cache', 'node', 'corepack'),
  npm_config_update_notifier: 'false'
};
// rsync records the ssh command it would use, which names the key.
const shims = { rsync: `echo "rsh $RSYNC_RSH" >> "${log}"\nexit 0` };
const refused = (r, text) =>
  !r.shipped &&
  r.said.some((l) => l.startsWith('REFUSING') && l.includes(text));
const shippedWith = (r, key) =>
  r.shipped &&
  r.status === 0 &&
  r.calls.includes(`rsh ssh -o IdentitiesOnly=yes -o BatchMode=yes -i ${key}`);

const cases = [
  {
    name: 'a DEPLOY_KEY in the shell',
    network: 'mainnet',
    env: { ...keys, DEPLOY_KEY: devKey },
    good: (r) => refused(r, 'DEPLOY_KEY is set')
  },
  {
    name: 'devnet, its variable naming a file that is not there',
    network: 'devnet',
    env: { ...keys, DEPLOY_KEY_DEVNET: join(repo.work, '..', 'no-such-key') },
    good: (r) => refused(r, 'no deploy key')
  },
  {
    name: "devnet, its variable unset, only mainnet's key in ~/.ssh",
    network: 'devnet',
    env: { ...ownHome, DEPLOY_KEY_MAINNET: '', DEPLOY_KEY_DEVNET: '' },
    good: (r) =>
      refused(r, `no deploy key at ${home}/.ssh/mvxsafe_deploy_devnet`)
  },
  {
    name: "devnet, its variable unset, mainnet's variable set",
    network: 'devnet',
    env: { ...ownHome, DEPLOY_KEY_MAINNET: mainKey, DEPLOY_KEY_DEVNET: '' },
    good: (r) => refused(r, 'no deploy key')
  },
  {
    name: "control: mainnet ships with mainnet's key",
    network: 'mainnet',
    env: keys,
    good: (r) => shippedWith(r, mainKey)
  },
  {
    name: "control: devnet ships with devnet's key",
    network: 'devnet',
    env: keys,
    good: (r) => shippedWith(r, devKey)
  },
  {
    name: "mainnet, its variable unset, devnet's set: the key in ~/.ssh",
    network: 'mainnet',
    env: { ...ownHome, DEPLOY_KEY_MAINNET: '', DEPLOY_KEY_DEVNET: devKey },
    good: (r) => shippedWith(r, homeKey)
  }
];

let wrong = 0;
try {
  for (const { name, network, env, good } of cases) {
    if (existsSync(log)) rmSync(log);
    const r = runDeploy(repo.work, { network, env, shims, skipAudit: true });
    const ok = good(r);
    if (!ok) wrong++;
    console.log(
      `${ok ? 'ok ' : 'BUG'} ${name}: exit ${r.status}, shipped ${r.shipped}`
    );
    console.log(
      indent([
        ...r.said.filter((l) => /^(REFUSING|Shipping)/.test(l)),
        ...r.calls.filter((l) => l.startsWith('rsh '))
      ])
    );
  }
} finally {
  repo.cleanup();
}
if (wrong) {
  console.log(
    `\nBUG (PR33-01): ${wrong} of ${cases.length} went the wrong way`
  );
  process.exit(1);
}
console.log(
  '\nOK: each site ships with its own key only, and a DEPLOY_KEY is refused'
);
