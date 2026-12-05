/**
 * @jest-environment node
 */
// A deploy from a source, which mvxsafe never proposes, is checked as an
// upgrade's source is (audit FIN-SGN-03, 5 Dec 2026): the network copies the
// code that is there when it is carried out, and runs its init with the EGLD.
jest.mock(
  'multisig/network',
  () => require('./contractsMock').contractsNetworkMock
);

import { Address } from '@multiversx/sdk-core';
import { inspectAction } from 'multisig/inspect';
import { predictSafeAddress, shardOf } from 'multisig/legacyCalls';
import { SAFE } from '../../__audit__/display/fixtures';
import { contract, mockAccounts, mockCode } from './contractsMock';

const STRANGER = new Address(new Uint8Array(32).fill(7)).toBech32();
// The first contract a wallet deploys sits in that wallet's shard.
const contractIn = (shard: number, nonce = 1) => {
  for (let fill = 1; fill < 255; fill++) {
    const wallet = new Address(new Uint8Array(32).fill(fill)).toBech32();
    if (shardOf(wallet) === shard) return predictSafeAddress(wallet, nonce);
  }
  throw new Error(`no wallet in shard ${shard}`);
};
const SOURCE = contractIn(shardOf(SAFE));
const ELSEWHERE = contractIn((shardOf(SAFE) + 1) % 3);

const deploy = (source: string, egld = 0n) => ({
  name: 'SCDeployFromSource',
  fields: [egld, source, Uint8Array.of(0x05, 0x00), []]
});
const toned = (checks: { tone: string; text: string }[], tone: string) =>
  checks.filter((check) => check.tone === tone).map((check) => check.text);

beforeEach(() => {
  for (const key of Object.keys(mockAccounts)) delete mockAccounts[key];
});

test('a source in another shard is red', async () => {
  mockAccounts[ELSEWHERE] = contract({
    owner: SAFE,
    hash: mockCode('elsewhere'),
    upgradeable: false
  });
  const { checks } = await inspectAction(deploy(ELSEWHERE), SAFE);
  expect(toned(checks, 'bad').join(' ')).toMatch(
    /Carrying this out will fail after the signatures and use the action up/
  );
});

test('an upgradeable source of someone else is red, and says where the EGLD goes', async () => {
  mockAccounts[SOURCE] = contract({
    owner: STRANGER,
    hash: mockCode('theirs'),
    upgradeable: true
  });
  const { checks } = await inspectAction(deploy(SOURCE, 5n * 10n ** 18n), SAFE);
  expect(toned(checks, 'bad')).toEqual([
    `The source is upgradeable: its owner ${STRANGER} can replace its code before this is carried out. The new contract would get whatever code is there then, and its init would run with the 5 EGLD this sends. A source should be deployed not upgradeable.`
  ]);
});

test('a source nobody can change is named with its code hash', async () => {
  mockAccounts[SOURCE] = contract({
    owner: STRANGER,
    hash: mockCode('fixed'),
    upgradeable: false
  });
  const { checks } = await inspectAction(deploy(SOURCE), SAFE);
  expect(toned(checks, 'bad')).toEqual([]);
  expect(toned(checks, 'ok').join(' ')).toMatch(
    /gets the source's code, hash [0-9a-f]{64}, which nobody can change/
  );
});

test('a source whose code was not returned holds the card until it is checked again', async () => {
  // The API states a code hash and returns no code.
  mockAccounts[SOURCE] = {
    ...contract({ owner: SAFE, hash: mockCode('unread'), upgradeable: false }),
    code: undefined
  };
  const inspection = await inspectAction(deploy(SOURCE), SAFE);
  expect(inspection.failed).toBe(true);
  expect(toned(inspection.checks, 'bad').join(' ')).toMatch(
    /could not be read just now/
  );
});
