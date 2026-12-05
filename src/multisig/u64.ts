/**
 * A token nonce, or the number of tokens in a MultiESDTNFTTransfer, as the
 * network's built-ins read it: big.Int's Uint64(), the low 64 bits of the
 * bytes. A nonce written as 2^64 + 1 moves nonce 1 (proven on devnet, audit
 * FIN-SGN-02, 5 Dec 2026), and a count of 2^64 + 1 was read as 1 by the VM the
 * contract was proven in (FIN-CAL-03). Read any other way, the card named a
 * nonce that exists nowhere, or lost its red check.
 */
const U64 = (1n << 64n) - 1n;

const whole = (bytes?: Uint8Array | null): bigint => {
  let value = 0n;
  for (const byte of bytes ?? []) value = (value << 8n) | BigInt(byte);
  return value;
};

export const u64Of = (bytes?: Uint8Array | null): bigint => whole(bytes) & U64;

/** More than a u64 holds: mvxsafe never writes a nonce or a count that way. */
export const beyondU64 = (bytes?: Uint8Array | null): boolean =>
  whole(bytes) > U64;
