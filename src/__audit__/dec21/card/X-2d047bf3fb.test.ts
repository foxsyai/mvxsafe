/**
 * @jest-environment node
 */
// X-2d047bf3fb, X-590f45ce28 and X-2d2a9b8e2e (audit of 21 Dec 2026): the
// checks of a card read every mvxvest key a proposal names, with no limit.
//
// A MultiESDTNFTTransfer the safe runs on itself can name hundreds of keys in
// the 9 KB of an action. inspectCancel reads, for each distinct cancel key,
// whether the safe holds it and mvxvest's vesting of it; keyLeavingChecks
// reads the vesting of every cancel key sent anywhere else, duplicates
// included. All of it goes through the one paced read queue the page shares,
// and the page's load waits for the checks: one proposer's card keeps the
// page loading for minutes, and again on every Refresh.
//
// mvxsafe proposes one key at a time. Expected: each key read once, at most a
// few read for one card, and the rest said in a red line with Sign held for a
// cancel; every key still named for a key that leaves the safe.
jest.mock('multisig/network', () => {
  const base =
    require('../../../multisig/tests/contractsMock').contractsNetworkMock;
  return {
    ...base,
    api: async (path: string) => {
      const held = /^\/accounts\/[^/]+\/nfts\/(.+)$/.exec(path);
      if (held) {
        mockReads.held++;
        return { identifier: held[1], balance: '1' };
      }
      return base.api(path);
    }
  };
});
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  readVestingFacts: jest.fn(async () => mockFacts),
  readVestingOfCancelKey: jest.fn(async () => {
    mockReads.vesting++;
    return null;
  })
}));

import { Address } from '@multiversx/sdk-core';
import { inspectAction } from 'multisig/inspect';
import { keyIdentifier, mvxvestFor, VestingFacts } from 'multisig/vesting';
import { BOB, SAFE } from '../../display/fixtures';

const V4 = '0e9ebff7c674c9fa4fb7c950a6edfb239a63ba688e88663b2f606ab45db04246';
const pin = mvxvestFor('devnet')!;
const mockReads = { held: 0, vesting: 0 };
const mockFacts: VestingFacts = {
  codeHash: V4,
  creationPaused: false,
  claimKeyIssued: true,
  cancelKeyIssued: true,
  claimKeyCollection: pin.claimKey,
  cancelKeyCollection: pin.cancelKey,
  fee: 0n,
  tokenFeeBps: 0,
  safePayableBySc: true,
  safeBalance: 0n,
  safeEgld: 10n ** 18n
};

const u8 = (text: string) => Uint8Array.from(Buffer.from(text));
const key = (bech32: string) =>
  Uint8Array.from(Buffer.from(new Address(bech32).toHex(), 'hex'));
const nonceBytes = (nonce: number) => {
  let hex = nonce.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  return Uint8Array.from(Buffer.from(hex, 'hex'));
};

/** MultiESDTNFTTransfer on the safe of these cancel-key nonces, then `after`. */
const keysTo = (receiver: string, nonces: number[], after: string[]) => ({
  name: 'SendAsyncCall',
  fields: [
    {
      to: SAFE,
      egld_amount: 0n,
      endpoint_name: u8('MultiESDTNFTTransfer'),
      arguments: [
        key(receiver),
        nonceBytes(nonces.length),
        ...nonces.flatMap((nonce) => [
          u8(pin.cancelKey),
          nonceBytes(nonce),
          Uint8Array.of(1)
        ]),
        ...after.map(u8)
      ]
    }
  ]
});

const range = (count: number) =>
  Array.from({ length: count }, (_, at) => at + 1);
const red = (checks: { tone: string; text: string; advisory?: boolean }[]) =>
  checks.filter((check) => check.tone === 'bad' && !check.advisory);

beforeEach(() => {
  mockReads.held = 0;
  mockReads.vesting = 0;
});

describe('a cancel on mvxvest', () => {
  test('control: one key is read once, with no line about keys left unread', async () => {
    const inspection = await inspectAction(
      keysTo(pin.address, [5], ['cancel']),
      SAFE
    );
    expect(mockReads.vesting).toBe(1);
    expect(mockReads.held).toBe(1);
    expect(
      inspection.checks.some((check) => /not read/i.test(check.text))
    ).toBe(false);
  });

  test('forty keys: a few are read, the rest are said in red and Sign is held', async () => {
    const inspection = await inspectAction(
      keysTo(pin.address, range(40), ['cancel']),
      SAFE
    );
    expect(mockReads.vesting).toBeLessThanOrEqual(10);
    expect(mockReads.held).toBeLessThanOrEqual(10);
    expect(
      red(inspection.checks).some((check) => /not read/i.test(check.text))
    ).toBe(true);
    expect(inspection.hold).toBe(true);
  });
});

describe('cancel keys sent anywhere else', () => {
  test('a key sent three times is read once', async () => {
    await inspectAction(keysTo(BOB, [7, 7, 7], []), SAFE);
    expect(mockReads.vesting).toBe(1);
  });

  test('forty keys: a few are read, and every key is still named in red', async () => {
    const inspection = await inspectAction(keysTo(BOB, range(40), []), SAFE);
    expect(mockReads.vesting).toBeLessThanOrEqual(10);
    const said = red(inspection.checks)
      .map((check) => check.text)
      .join('\n');
    for (const nonce of range(40)) {
      expect(said).toContain(keyIdentifier(pin.cancelKey, nonce));
    }
  });
});
