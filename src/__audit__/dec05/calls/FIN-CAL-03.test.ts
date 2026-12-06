/**
 * @jest-environment node
 */
// FIN-CAL-03: the "a cancel/claim key is leaving the safe" red check
// (keyLeavingChecks, added by PR #26) is silently bypassed by a count that
// overflows 64 bits in a MultiESDTNFTTransfer.
//
// On chain the number of transfers in a MultiESDTNFTTransfer is read with
//   numOfTransfers := big.NewInt(0).SetBytes(Arguments[1]).Uint64()
// (mx-chain-vm-common-go builtInFunctions/multiESDTNFTTransfer.go:279), i.e.
// the LOW 64 bits. So a count argument of 9 bytes 0x01_00000000_00000001
// (2^64 + 1) is read as 1, and the single transfer after it runs normally.
// Proven in the Go VM against the exact mainnet bytecode in
// audit-2026-12-05/calls/proofs/FIN-CAL-03.mjs (the safe's NFT really moves to
// the rogue through a safe self-call with this overflowed count).
//
// keyLeavingChecks, instead, parses the count in JavaScript as
//   const count = Number(bigOf(args[1]));
//   if (!Number.isInteger(count) || count < 1 || args.length < 2 + count * 3)
//     return [];
// For 2^64 + 1, Number(...) is ~1.8e19 (a valid integer-valued float), so
// args.length (5) < 2 + count*3 (~5.5e19) and the function returns [] -- no
// check at all. A rogue proposer can therefore file a MultiESDTNFTTransfer that
// sends the safe's mvxvest cancel key (or claim key) to themselves with this
// overflowed count, and the loud red "whoever holds it can take what has not
// vested -- Do not sign it" never appears. (The sentence degrades to the
// generic "Call MultiESDTNFTTransfer(...) on this safe itself" fallback; no red
// tone is raised for the key leaving.)
//
// Correct behaviour: the same logical transfer must raise the same red flag
// whatever padding the count carries; a count that does not fit u64, or whose
// real (truncated) value is 1, must not make the check vanish. The control is
// the identical transfer with a plain one-byte count, which IS flagged today.
jest.mock(
  'multisig/network',
  () => require('../../display/fixtures').networkMock
);
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  // The vesting behind the key cannot be read here; keyLeavingChecks still
  // flags the key leaving (the "one of mvxvest's cancel keys" wording).
  readVestingOfCancelKey: jest.fn(async () => null)
}));

import { Address } from '@multiversx/sdk-core';
import { mvxvestFor } from 'multisig/vesting';
import { keyLeavingChecks } from 'multisig/vestingCard';
import { BOB, SAFE } from '../../display/fixtures';

const pin = mvxvestFor('devnet')!;
const u8 = (text: string) => Uint8Array.from(Buffer.from(text));
const pk = (bech32: string) => Address.newFromBech32(bech32).getPublicKey();

// A MultiESDTNFTTransfer, run on the safe itself, sending ONE cancel key to the
// rogue. `count` is the bytes of args[1] (the number of transfers).
const sendKeyAway = (count: Uint8Array) => ({
  to: SAFE,
  endpoint: 'MultiESDTNFTTransfer',
  safe: SAFE,
  args: [
    pk(BOB), // receiver (the rogue), 32 bytes
    count, // number of transfers
    u8(pin.cancelKey), // the mvxvest cancel-key collection
    Uint8Array.of(1), // nonce 1
    Uint8Array.of(1) // amount 1
  ]
});

const flagsKeyLeaving = (checks: { tone: string; text: string }[]) =>
  checks.some(
    (c) =>
      c.tone === 'bad' &&
      /cancel key|one of mvxvest's cancel keys|has not vested/i.test(c.text)
  );

test('control: a plain one-byte count flags the cancel key leaving (bad)', async () => {
  const checks = await keyLeavingChecks(sendKeyAway(Uint8Array.of(1)));
  expect(flagsKeyLeaving(checks)).toBe(true);
});

test('a count of 2^64 + 1 (read as 1 on chain) must still flag the key leaving', async () => {
  // 0x01_00_00_00_00_00_00_00_01 = 2^64 + 1, which the VM reads as 1.
  const overflow = Uint8Array.of(1, 0, 0, 0, 0, 0, 0, 0, 1);
  const checks = await keyLeavingChecks(sendKeyAway(overflow));
  expect(flagsKeyLeaving(checks)).toBe(true);
});
