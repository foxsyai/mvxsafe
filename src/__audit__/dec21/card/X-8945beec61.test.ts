/**
 * @jest-environment node
 */
// X-8945beec61 (audit of 21 Dec 2026): an upgrade or a deploy from a source
// that holds no code does not hold Sign.
//
// The card said "The source holds no code. Carrying this out would fail." and
// left Sign and Carry it out free. A contract address follows from its
// deployer and nonce: whoever controls the deployer can put any code there
// after the signatures, and the upgrade or the deploy then copies that code,
// a deploy running its init with the safe's EGLD.
//
// Expected: the line says that code can still be put there, and Sign is held,
// for an upgrade and for a deploy.
jest.mock(
  'multisig/network',
  () => require('../../../multisig/tests/contractsMock').contractsNetworkMock
);

import { inspectAction } from 'multisig/inspect';
import { predictSafeAddress } from 'multisig/legacyCalls';
import {
  contract,
  mockAccounts,
  mockCode
} from '../../../multisig/tests/contractsMock';
import { CAROL, SAFE } from '../../display/fixtures';

const OWNED = predictSafeAddress(CAROL, 7);
const SOURCE = predictSafeAddress(CAROL, 8);
const EMPTY = predictSafeAddress(CAROL, 9); // a contract not deployed yet
const METADATA = Uint8Array.of(0x05, 0x00);

const upgrade = (source: string) => ({
  name: 'SCUpgradeFromSource',
  fields: [OWNED, 0n, source, METADATA, []]
});
const deploy = (source: string) => ({
  name: 'SCDeployFromSource',
  fields: [10n ** 18n, source, METADATA, []]
});

beforeEach(() => {
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockAccounts[OWNED] = contract({ owner: SAFE, hash: '22'.repeat(32) });
  mockAccounts[SOURCE] = contract({
    owner: SAFE,
    hash: mockCode('source'),
    upgradeable: false
  });
});

describe('control: a source with code', () => {
  test('an upgrade from it is not held for its code', async () => {
    const inspection = await inspectAction(upgrade(SOURCE), SAFE);
    expect(inspection.checks.some((c) => /holds no code/.test(c.text))).toBe(
      false
    );
    expect(inspection.hold).toBeUndefined();
  });

  test('a deploy from it is not held', async () => {
    const inspection = await inspectAction(deploy(SOURCE), SAFE);
    expect(inspection.hold).toBeUndefined();
  });
});

describe('X-8945beec61: a source with no code', () => {
  for (const [what, action] of [
    ['an upgrade', upgrade(EMPTY)],
    ['a deploy', deploy(EMPTY)]
  ] as const) {
    test(`${what}: said that code can still be put there, and Sign is held`, async () => {
      const inspection = await inspectAction(action, SAFE);
      expect(
        inspection.checks.some(
          (check) =>
            check.tone === 'bad' &&
            /holds no code/.test(check.text) &&
            /can put any code there/.test(check.text)
        )
      ).toBe(true);
      expect(inspection.hold).toBe(true);
    });
  }
});
