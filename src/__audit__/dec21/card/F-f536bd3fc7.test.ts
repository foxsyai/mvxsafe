/**
 * @jest-environment node
 */
// F-f536bd3fc7 (audit of 21 Dec 2026): one reading only for arguments of 9 to
// 32 bytes.
//
// describeArgument says a word of up to 8 bytes both as text and as a number
// (UPG-03), but a longer word only as text, and every 32-byte value only as an
// address. The proposer chooses the bytes: an amount padded with zeros to 32
// bytes reads "erd1qqq...", and the 9 bytes of "MaxAmount", about 1,427 at 18
// decimals, read as the word alone. A signer approving a withdrawal from a
// contract the safe owns sees no number.
//
// Expected: the number is said next to a word of 9 to 31 bytes, and next to a
// 32-byte value that is too small to be an address (a contract's address
// starts with 8 zero bytes and 0500, a system contract's with 9 and 01), with
// the text or the address kept as it was.
import { Address } from '@multiversx/sdk-core';
import { describeArgument, formatUnits } from 'multisig/describe';
import { ALICE, ESDT_SYSTEM_SC, SAFE } from '../../display/fixtures';

const utf8 = (text: string) => Uint8Array.from(Buffer.from(text));
const asNumber = (bytes: Uint8Array) =>
  bytes.reduce((value, byte) => (value << 8n) + BigInt(byte), 0n);
const grouped = (value: bigint) =>
  value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const padded = (value: bigint) => {
  const bytes = new Uint8Array(32);
  for (let at = 31, rest = value; rest > 0n; at--, rest >>= 8n)
    bytes[at] = Number(rest & 0xffn);
  return bytes;
};
const key = (bech32: string) =>
  Uint8Array.from(Buffer.from(new Address(bech32).toHex(), 'hex'));

describe('controls: addresses stay addresses alone', () => {
  for (const [what, address] of [
    ['a wallet', ALICE],
    ['a contract', SAFE],
    ['a system contract', ESDT_SYSTEM_SC]
  ] as const) {
    test(`${what} is its address, and nothing else`, () => {
      expect(describeArgument(key(address))).toBe(address);
    });
  }

  test('a word of up to 8 bytes is said both ways, as before (UPG-03)', () => {
    const text = describeArgument(utf8('disabled'));
    expect(text).toContain('disabled');
    expect(text).toContain(grouped(asNumber(utf8('disabled'))));
  });
});

describe('F-f536bd3fc7: the number next to a longer word', () => {
  test('"MaxAmount", 9 bytes, is also said as its number and in EGLD', () => {
    const bytes = utf8('MaxAmount');
    const text = describeArgument(bytes);
    expect(text).toContain('MaxAmount');
    expect(text).toContain(grouped(asNumber(bytes)));
    expect(text).toContain(`${formatUnits(asNumber(bytes), 18)} EGLD`);
  });

  test('a word of 31 bytes is also said as its number', () => {
    const bytes = utf8('A'.repeat(31));
    const text = describeArgument(bytes);
    expect(text).toContain('A'.repeat(31));
    expect(text).toContain(grouped(asNumber(bytes)));
  });
});

describe('F-f536bd3fc7: the number next to a 32-byte amount', () => {
  test('1,000 EGLD padded to 32 bytes is said as the number too', () => {
    const amount = 1000n * 10n ** 18n;
    const bytes = padded(amount);
    const text = describeArgument(bytes);
    expect(text).toContain(new Address(bytes).toBech32());
    expect(text).toContain(grouped(amount));
    expect(text).toContain('1,000 EGLD');
  });

  test('the largest 16-byte amount padded to 32 bytes is said as the number too', () => {
    const amount = (1n << 128n) - 1n;
    const text = describeArgument(padded(amount));
    expect(text).toContain(grouped(amount));
  });
});
