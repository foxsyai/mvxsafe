/**
 * @jest-environment node
 *
 * FIN-SGN-02 (medium): an NFT/SFT nonce longer than 8 bytes is shown in full in
 * the sentence, but the network reads only its low 64 bits, so the card names a
 * different (non-existent) nonce than the one that actually moves.
 *
 * Chain fact (mx-chain-vm-common-go): both the single and the multi NFT
 * transfer read the nonce as `big.NewInt(0).SetBytes(arg).Uint64()`
 * (builtInFunctions_esdtNFTTransfer.go:258, builtInFunctions_multiESDTNFTTransfer.go:364,
 * parsers_esdtTransferParser.go:132/213) — the low 64 bits, ungated. Confirmed
 * read-only on devnet: an ESDTNFTTransfer with nonce bytes 010000000000000001
 * (2^64 + 1) is accepted and costs the same as the held nonce 1, while nonce
 * 010000000000000003 (2^64 + 3) fails "new NFT data on sender" exactly as the
 * not-held nonce 3 does. So the chain moves nonce 1.
 *
 * describe.ts shows the full bigint: `tokenAmount` prints ` nonce ${nonce}` with
 * `bytesToBigInt(args[1])`, no truncation. A signer who owns a valuable NFT at
 * nonce 1 reads "nonce 18446744073709551617", a nonce that exists nowhere,
 * judges it harmless, and signs away nonce 1.
 *
 * Correct behaviour, asserted here: the nonce in the sentence is the one the
 * chain will actually move (the value modulo 2^64).
 */
jest.mock(
  'multisig/network',
  () => require('../../display/fixtures').networkMock
);

import { Address } from '@multiversx/sdk-core';
import { describeAction } from 'multisig/describe';
import { SAFE, useTokens, utf8 } from '../../display/fixtures';

const TWO_64 = 1n << 64n;
const RECIPIENT = new Address(new Uint8Array(32).fill(9)).getPublicKey();
const nonceBytes = (value: bigint) => {
  let hex = value.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  return Uint8Array.from(Buffer.from(hex, 'hex'));
};

const nftTransfer = (nonce: Uint8Array) => ({
  name: 'SendAsyncCall',
  fields: [
    {
      to: SAFE,
      egld_amount: 0n,
      endpoint_name: utf8('ESDTNFTTransfer'),
      // token, nonce, amount, receiver
      arguments: [utf8('NFTS-abc123'), nonce, Uint8Array.of(1), RECIPIENT]
    }
  ]
});

// The nonce the sentence shows, as its decimal string (kept a string so a
// failed assertion carries no BigInt through jest's worker IPC).
const shownNonce = (sentence: string) => {
  const match = sentence.match(/nonce (\d+)/);
  expect(match).toBeTruthy();
  return match![1];
};
// The nonce the chain actually moves: the low 64 bits of the argument.
const onChain = (value: bigint) => (value % TWO_64).toString();

beforeEach(() => {
  useTokens({
    'NFTS-abc123': {
      decimals: 0,
      ticker: 'NFTS',
      name: 'Nfts',
      type: 'NonFungibleESDT'
    }
  });
});

test('control: an ordinary nonce is shown as it is', async () => {
  const sentence = await describeAction(nftTransfer(Uint8Array.of(7)), SAFE);
  expect(sentence).toMatch(/NFTS-abc123/);
  expect(shownNonce(sentence)).toBe(onChain(7n));
});

test('a nonce above 2^64 is shown as the nonce the chain actually moves', async () => {
  // Bytes 01 00000000 00000001 = 2^64 + 1; the chain moves nonce 1.
  const sentence = await describeAction(
    nftTransfer(nonceBytes(TWO_64 + 1n)),
    SAFE
  );
  expect(shownNonce(sentence)).toBe(onChain(TWO_64 + 1n));
});

test('the same truncation in a MultiESDTNFTTransfer', async () => {
  const action = {
    name: 'SendAsyncCall',
    fields: [
      {
        to: SAFE,
        egld_amount: 0n,
        endpoint_name: utf8('MultiESDTNFTTransfer'),
        // receiver, count, (token, nonce, amount)
        arguments: [
          RECIPIENT,
          Uint8Array.of(1),
          utf8('NFTS-abc123'),
          nonceBytes(TWO_64 + 2n),
          Uint8Array.of(1)
        ]
      }
    ]
  };
  const sentence = await describeAction(action, SAFE);
  expect(shownNonce(sentence)).toBe(onChain(TWO_64 + 2n));
});
