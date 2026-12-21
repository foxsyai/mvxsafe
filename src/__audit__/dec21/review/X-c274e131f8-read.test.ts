/**
 * @jest-environment node
 */
// X-c274e131f8, every account a card reads (review of the merged fixes,
// 21 Dec 2026).
//
// "Check again" and a transaction of this tab let go of the cached reads of
// the safe and of an upgrade's target and source, and of nothing else. A
// deploy's source and the contract a call goes to are read through the same
// two-minute cache, so a card checked again said what it had read before.
//
// Expected: each inspection names the accounts it read, for the page to let
// go of them.
jest.mock(
  'multisig/network',
  () => require('../../../multisig/tests/contractsMock').contractsNetworkMock
);

import { Address } from '@multiversx/sdk-core';
import { inspectAction } from 'multisig/inspect';
import { predictSafeAddress } from 'multisig/legacyCalls';
import {
  contract,
  mockAccounts,
  mockTrial
} from '../../../multisig/tests/contractsMock';
import { CAROL, SAFE } from '../../display/fixtures';

const u8 = (text: string) => Uint8Array.from(Buffer.from(text));
const key = (bech32: string) =>
  Uint8Array.from(Buffer.from(new Address(bech32).toHex(), 'hex'));

const TOKEN = 'TOKEN-123456'; // a placeholder, not a real token
const SOURCE = predictSafeAddress(SAFE, 3);
const CALLED = predictSafeAddress(CAROL, 7);
const EMPTY = predictSafeAddress(CAROL, 9);

const accountsRead = (inspection: unknown): string[] =>
  (inspection as { accountsRead?: string[] }).accountsRead ?? [];

beforeEach(() => {
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockAccounts[SOURCE] = contract({
    owner: SAFE,
    hash: '33'.repeat(32),
    upgradeable: false
  });
  mockAccounts[CALLED] = contract({ owner: SAFE, hash: '22'.repeat(32) });
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

test("a deploy names its source's account", async () => {
  const inspection = await inspectAction(
    {
      name: 'SCDeployFromSource',
      fields: [0n, SOURCE, Uint8Array.of(0x05, 0x00), []]
    },
    SAFE
  );
  expect(accountsRead(inspection)).toContain(SOURCE);
});

test('a call names the contract it calls', async () => {
  const inspection = await inspectAction(
    {
      name: 'SendAsyncCall',
      fields: [
        {
          to: CALLED,
          egld_amount: 0n,
          endpoint_name: u8('deposit'),
          arguments: []
        }
      ]
    },
    SAFE
  );
  expect(accountsRead(inspection)).toContain(CALLED);
});

test('a token transfer the safe runs on itself names the receiver in its arguments', async () => {
  const inspection = await inspectAction(
    {
      name: 'SendAsyncCall',
      fields: [
        {
          to: SAFE,
          egld_amount: 0n,
          endpoint_name: u8('MultiESDTNFTTransfer'),
          arguments: [
            key(EMPTY),
            Uint8Array.of(1),
            u8(TOKEN),
            new Uint8Array(0),
            Uint8Array.of(0x64),
            u8('deposit')
          ]
        }
      ]
    },
    SAFE
  );
  expect(accountsRead(inspection)).toContain(EMPTY);
});

test('an upgrade names its target and source', async () => {
  const inspection = await inspectAction(
    {
      name: 'SCUpgradeFromSource',
      fields: [CALLED, 0n, SOURCE, Uint8Array.of(0x05, 0x00), []]
    },
    SAFE
  );
  expect(accountsRead(inspection)).toEqual(
    expect.arrayContaining([CALLED, SOURCE])
  );
});
