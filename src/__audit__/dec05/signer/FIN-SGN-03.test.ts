/**
 * @jest-environment node
 *
 * FIN-SGN-03 (medium): a deploy from source carries no checks at all, so a
 * deploy that sends the safe's EGLD into code an attacker can swap before it is
 * carried out is signed with nothing said against it.
 *
 * `inspectAction` (inspect.ts) routes SCUpgradeFromSource through
 * `inspectUpgrade`, which reads the source and warns when it is upgradeable and
 * owned by someone other than the safe ("its owner ... can replace its code
 * before this is carried out"), when it is in the wrong shard, when it holds no
 * code, and so on. SCDeployFromSource falls to the `default` branch and gets
 * `checks: []`. Yet a deploy from source copies the source's code and runs its
 * init with the EGLD the action carries (CallActionData.amount): if the source
 * is upgradeable and owned by the proposer, they replace its code between the
 * signatures and the perform, and the init that runs with the safe's EGLD is
 * not the one the board reviewed.
 *
 * Attacker: a rogue proposer who owns an upgradeable source contract. They
 * propose "Deploy a new contract with the code of <source>, sending N EGLD to
 * it". The card shows that sentence (SEE-02) and no checks whatever.
 *
 * Correct behaviour, asserted here: a deploy from an upgradeable, foreign-owned
 * source is not silent — it carries at least one red check, as the upgrade from
 * the same source does. (A deploy from a sound source stays clean.)
 */
jest.mock(
  'multisig/network',
  () => require('../../../multisig/tests/contractsMock').contractsNetworkMock
);

import { Address } from '@multiversx/sdk-core';
import { inspectAction } from 'multisig/inspect';
import { contract, mockAccounts, mockCode } from 'multisig/tests/contractsMock';
import { SAFE } from '../../display/fixtures';

// SAFE is in shard 1.
const STRANGER = new Address(new Uint8Array(32).fill(7)).toBech32();
// An upgradeable source contract owned by the stranger (its code can change).
const HOSTILE_SOURCE =
  'erd1qqqqqqqqqqqqqpgqntmhxqa29ar4juhlprjjxaq790ykcj3uaujq2l9dzg';
// A sound source: in the safe's shard, owned by the safe, not upgradeable.
const GOOD_SOURCE =
  'erd1qqqqqqqqqqqqqpgq6qr0w0zzyysklfneh32eqp2cf383zc89d8sstnkl60';
const UPGRADEABLE = Uint8Array.of(0x05, 0x00); // upgradeable + readable

const deploy = (amount: bigint, source: string) => ({
  name: 'SCDeployFromSource',
  fields: [amount, source, UPGRADEABLE, []]
});

const upgrade = (amount: bigint, source: string) => ({
  name: 'SCUpgradeFromSource',
  fields: [
    HOSTILE_SOURCE /* target, unused here */,
    amount,
    source,
    UPGRADEABLE,
    []
  ]
});

beforeEach(() => {
  for (const key of Object.keys(mockAccounts)) delete mockAccounts[key];
  mockAccounts[HOSTILE_SOURCE] = contract({
    owner: STRANGER,
    hash: mockCode('hostile'),
    upgradeable: true
  });
  mockAccounts[GOOD_SOURCE] = contract({
    owner: SAFE,
    hash: mockCode('good'),
    upgradeable: false
  });
});

test('control: an upgrade from the same hostile source is flagged red', async () => {
  // Proves the app knows how to warn about an upgradeable, foreign-owned source.
  const { checks } = await inspectAction(upgrade(0n, HOSTILE_SOURCE), SAFE);
  expect(
    checks.some(
      (check) => check.tone === 'bad' && /replace its code/i.test(check.text)
    )
  ).toBe(true);
});

test('control: a deploy from a sound source carries no red check', async () => {
  const { checks } = await inspectAction(deploy(0n, GOOD_SOURCE), SAFE);
  expect(checks.some((check) => check.tone === 'bad')).toBe(false);
});

test('a deploy sending EGLD into an upgradeable, foreign-owned source is not silent', async () => {
  const { checks } = await inspectAction(
    deploy(5n * 10n ** 18n, HOSTILE_SOURCE),
    SAFE
  );
  // Today inspectAction returns checks: [] for every SCDeployFromSource.
  expect(checks.some((check) => check.tone === 'bad')).toBe(true);
});
