/**
 * @jest-environment node
 */
// X-1a24c64c4c, the receiver in the arguments (review of the merged fixes,
// 21 Dec 2026).
//
// The fix says in red that there is no contract at an address that holds no
// code, and holds Sign. It read only the action's own receiver, and only when
// that was not the safe. ESDTNFTTransfer and MultiESDTNFTTransfer, which the
// safe runs on itself, carry their real receiver in their arguments, so a
// function called after such a transfer at an address with no code went
// unsaid, while the same payment as ESDTTransfer to that address was held.
// And an account that could not be read was said in amber with nothing held,
// where an upgrade whose accounts could not be read is red and held.
//
// Expected: the same red line and hold for the receiver in the arguments when
// a function is named after the transfer; an unread account red and held,
// with the card's "Check again". A plain transfer with no function to an
// address with no code is a payment and stays without the line.
const mockFailing = new Set<string>();
jest.mock('multisig/network', () => {
  const base =
    require('../../../multisig/tests/contractsMock').contractsNetworkMock;
  return {
    ...base,
    api: async (path: string) => {
      if (mockFailing.has(path)) throw new Error('503');
      return base.api(path);
    }
  };
});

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
const OWNED = predictSafeAddress(CAROL, 7);
const EMPTY = predictSafeAddress(CAROL, 9); // a contract not deployed yet

const call = (
  to: string,
  endpoint: string,
  args: Uint8Array[],
  name = 'SendAsyncCall',
  egld = 0n
) => ({
  name,
  fields: [
    { to, egld_amount: egld, endpoint_name: u8(endpoint), arguments: args }
  ]
});

const esdtTransfer = (to: string, after: string[]) =>
  call(to, 'ESDTTransfer', [u8(TOKEN), Uint8Array.of(0x64), ...after.map(u8)]);

const nftTransfer = (receiver: string, after: string[]) =>
  call(SAFE, 'ESDTNFTTransfer', [
    u8(TOKEN),
    Uint8Array.of(1),
    Uint8Array.of(1),
    key(receiver),
    ...after.map(u8)
  ]);

const multiTransfer = (receiver: string, after: string[]) =>
  call(SAFE, 'MultiESDTNFTTransfer', [
    key(receiver),
    Uint8Array.of(1),
    u8(TOKEN),
    new Uint8Array(0),
    Uint8Array.of(0x64),
    ...after.map(u8)
  ]);

type Checked = { tone: string; text: string; advisory?: boolean };
const noContractLine = (checks: Checked[], at: string) =>
  checks.some(
    (check) =>
      check.tone === 'bad' &&
      !check.advisory &&
      check.text.includes(`There is no contract at ${at}`)
  );

beforeEach(() => {
  mockFailing.clear();
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockAccounts[OWNED] = contract({ owner: SAFE, hash: '22'.repeat(32) });
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

describe('controls', () => {
  test('ESDTTransfer with a function to an address with no code: red and held, as before', async () => {
    const inspection = await inspectAction(
      esdtTransfer(EMPTY, ['deposit']),
      SAFE
    );
    expect(noContractLine(inspection.checks, EMPTY)).toBe(true);
    expect(inspection.hold).toBe(true);
  });

  test('a function after a transfer to a contract with code: no line, nothing held', async () => {
    for (const action of [
      nftTransfer(OWNED, ['deposit']),
      multiTransfer(OWNED, ['deposit'])
    ]) {
      const inspection = await inspectAction(action, SAFE);
      expect(
        inspection.checks.some((check) => /no contract at/i.test(check.text))
      ).toBe(false);
      expect(inspection.hold).toBeUndefined();
    }
  });

  test('tokens with no function after them to an address with no code: a payment, no line', async () => {
    for (const action of [nftTransfer(EMPTY, []), multiTransfer(EMPTY, [])]) {
      const inspection = await inspectAction(action, SAFE);
      expect(
        inspection.checks.some((check) => /no contract at/i.test(check.text))
      ).toBe(false);
      expect(inspection.hold).toBeUndefined();
    }
  });

  test('plain EGLD with no function to an address with no code: a payment, no line', async () => {
    const inspection = await inspectAction(
      call(EMPTY, '', [], 'SendTransferExecute', 10n ** 18n),
      SAFE
    );
    expect(
      inspection.checks.some((check) => /no contract at/i.test(check.text))
    ).toBe(false);
    expect(inspection.hold).toBeUndefined();
  });
});

test('ESDTNFTTransfer the safe runs on itself, calling a function at an address with no code: red and held', async () => {
  const inspection = await inspectAction(nftTransfer(EMPTY, ['deposit']), SAFE);
  expect(noContractLine(inspection.checks, EMPTY)).toBe(true);
  expect(inspection.hold).toBe(true);
});

test('MultiESDTNFTTransfer the safe runs on itself, calling a function at an address with no code: red and held', async () => {
  const inspection = await inspectAction(
    multiTransfer(EMPTY, ['deposit']),
    SAFE
  );
  expect(noContractLine(inspection.checks, EMPTY)).toBe(true);
  expect(inspection.hold).toBe(true);
});

test('a called contract that could not be read is said in red and held, with Check again', async () => {
  mockFailing.add(`/accounts/${EMPTY}`);
  const inspection = await inspectAction(
    call(EMPTY, 'deposit', [], 'SendAsyncCall', 10n ** 18n),
    SAFE
  );
  expect(
    inspection.checks.some(
      (check) =>
        check.tone === 'bad' &&
        !check.advisory &&
        /could not be read/i.test(check.text)
    )
  ).toBe(true);
  expect(inspection.hold).toBe(true);
  expect(inspection.failed).toBe(true);
});

test('a receiver in the arguments that could not be read is said in red and held', async () => {
  mockFailing.add(`/accounts/${EMPTY}`);
  const inspection = await inspectAction(
    multiTransfer(EMPTY, ['deposit']),
    SAFE
  );
  expect(
    inspection.checks.some(
      (check) =>
        check.tone === 'bad' &&
        !check.advisory &&
        /could not be read/i.test(check.text)
    )
  ).toBe(true);
  expect(inspection.hold).toBe(true);
});
