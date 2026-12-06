/**
 * @jest-environment node
 */
// A token nonce, and the number of tokens in a MultiESDTNFTTransfer, read as
// the network's built-ins read them: the low 64 bits (audits FIN-SGN-02 and
// FIN-CAL-03, 5 Dec 2026). Written as more than a 64-bit number, the card is
// red and held: mvxsafe never writes one that way.
jest.mock(
  'multisig/network',
  () => require('./contractsMock').contractsNetworkMock
);

import { Address } from '@multiversx/sdk-core';
import { describeAction } from 'multisig/describe';
import { inspectAction } from 'multisig/inspect';
import { beyondU64, u64Of } from 'multisig/u64';
import { readVestingCall } from 'multisig/vesting';
import { BOB, SAFE } from '../../__audit__/display/fixtures';
import { contract, mockAccounts, mockTrial } from './contractsMock';

const u8 = (text: string) => Uint8Array.from(Buffer.from(text));
const pk = (bech32: string) => Address.newFromBech32(bech32).getPublicKey();
const big = (value: bigint) => {
  let hex = value.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  return Uint8Array.from(Buffer.from(hex, 'hex'));
};
const TWO_64 = 1n << 64n;
const NFT = 'NFTS-abc123';

const onItself = (endpoint: string, args: Uint8Array[]) => ({
  name: 'SendAsyncCall',
  fields: [
    { to: SAFE, egld_amount: 0n, endpoint_name: u8(endpoint), arguments: args }
  ]
});
const red = (checks: { tone: string; text: string }[]) =>
  checks.filter((check) => check.tone === 'bad').map((check) => check.text);

beforeEach(() => {
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

describe('the reader', () => {
  test.each([
    [Uint8Array.of(), 0n, false],
    [Uint8Array.of(7), 7n, false],
    [big(TWO_64 - 1n), TWO_64 - 1n, false],
    [Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, 1), 1n, false],
    [big(TWO_64 + 1n), 1n, true],
    [big(TWO_64 * 5n + 3n), 3n, true]
  ])('%p reads as %p', (bytes, value, beyond) => {
    expect(u64Of(bytes)).toBe(value);
    expect(beyondU64(bytes)).toBe(beyond);
  });
});

describe('a nonce written as more than 64 bits', () => {
  const transfer = (nonce: Uint8Array) =>
    onItself('ESDTNFTTransfer', [u8(NFT), nonce, Uint8Array.of(1), pk(BOB)]);

  test('the sentence names the nonce that moves, and the card is red and held', async () => {
    const action = transfer(big(TWO_64 + 1n));
    expect(await describeAction(action, SAFE)).toMatch(
      new RegExp(`${NFT} nonce 1 .*to ${BOB}`)
    );
    const inspection = await inspectAction(action, SAFE);
    expect(inspection.hold).toBe(true);
    expect(red(inspection.checks).join(' ')).toMatch(
      /A nonce is written as more than a 64-bit number\. The network reads only its last 8 bytes, so it moves nonce 1/
    );
  });

  test('an ordinary nonce is not held', async () => {
    const inspection = await inspectAction(transfer(Uint8Array.of(7)), SAFE);
    expect(inspection.hold).toBeUndefined();
    expect(red(inspection.checks)).toEqual([]);
  });

  test('in a MultiESDTNFTTransfer too', async () => {
    const inspection = await inspectAction(
      onItself('MultiESDTNFTTransfer', [
        pk(BOB),
        Uint8Array.of(2),
        u8(NFT),
        Uint8Array.of(4),
        Uint8Array.of(1),
        u8(NFT),
        big(TWO_64 + 2n),
        Uint8Array.of(1)
      ]),
      SAFE
    );
    expect(inspection.hold).toBe(true);
    expect(red(inspection.checks).join(' ')).toMatch(/moves nonce 2,/);
  });
});

describe('a count written as more than 64 bits', () => {
  test('is red and held, and what follows it is read as the low bits say', async () => {
    // Read as one transfer, then ChangeOwnerAddress on the receiver.
    const inspection = await inspectAction(
      onItself('MultiESDTNFTTransfer', [
        pk(BOB),
        big(TWO_64 + 1n),
        u8(NFT),
        Uint8Array.of(1),
        Uint8Array.of(1),
        u8('ChangeOwnerAddress'),
        pk(BOB)
      ]),
      SAFE
    );
    expect(inspection.hold).toBe(true);
    const texts = red(inspection.checks).join(' ');
    expect(texts).toMatch(
      /The number of tokens it sends is written as more than a 64-bit number/
    );
    expect(texts).toMatch(
      /After the token transfer it calls ChangeOwnerAddress/
    );
  });

  test('a vesting cancel reads the key nonce the chain moves', () => {
    const call = readVestingCall({
      to: SAFE,
      endpoint: 'MultiESDTNFTTransfer',
      safe: SAFE,
      args: [
        pk(BOB),
        big(TWO_64 + 1n),
        u8('VKEY-abcdef'),
        big(TWO_64 + 5n),
        Uint8Array.of(1),
        u8('cancel')
      ]
    });
    expect(call?.kind).toBe('cancel');
    expect((call as any).keys[0].nonce).toBe(5n);
  });
});
