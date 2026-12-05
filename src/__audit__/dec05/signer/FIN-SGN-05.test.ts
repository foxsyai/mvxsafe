/**
 * @jest-environment node
 *
 * FIN-SGN-05 (low): a leading byte-order mark is stripped before the text is
 * made visible, so the DISP-10 guarantee is bypassed.
 *
 * DISP-10 (7 Oct 2026): `visible()` rewrites every character outside printable
 * ASCII as [U+XXXX], so an invisible or direction-changing character in an
 * endpoint name or token identifier cannot make one name look like another.
 * But `decodeText = new TextDecoder().decode` strips a leading U+FEFF (the BOM)
 * by default, before `visible()` ever sees it. So an endpoint whose bytes are
 * EF BB BF followed by "ESDTTransfer" decodes to exactly "ESDTTransfer":
 * describeAction takes the token-transfer branch and writes "Send 1,000
 * TOKEN-abc123 to ...", while on chain the function name carries the BOM and is
 * not the built-in ESDTTransfer at all, so no token moves. The bytes and the
 * sentence disagree, and the invisible character that causes it is never shown.
 *
 * Correct behaviour, asserted here: a leading BOM is surfaced by `visible()`
 * like every other non-printable character, so the sentence shows [U+FEFF]
 * rather than reading as a clean, different call.
 */
jest.mock(
  'multisig/network',
  () => require('../../display/fixtures').networkMock
);

import { Address } from '@multiversx/sdk-core';
import { describeAction } from 'multisig/describe';
import { SAFE, useTokens, utf8 } from '../../display/fixtures';

const RECIPIENT = new Address(new Uint8Array(32).fill(9)).toBech32();
const BOM = Uint8Array.of(0xef, 0xbb, 0xbf);
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

const call = (endpoint: Uint8Array) => ({
  name: 'SendAsyncCall',
  fields: [
    {
      to: RECIPIENT,
      egld_amount: 0n,
      endpoint_name: endpoint,
      arguments: [
        utf8('TOKEN-abc123'),
        Uint8Array.from(Buffer.from('3b9aca00', 'hex'))
      ]
    }
  ]
});

beforeEach(() => {
  useTokens({
    'TOKEN-abc123': { decimals: 6, ticker: 'TOKEN', name: 'Token' }
  });
});

test('control: a plain ESDTTransfer reads as a token transfer, no escape', async () => {
  const sentence = await describeAction(call(utf8('ESDTTransfer')), SAFE);
  expect(sentence).toMatch(/Send .*TOKEN-abc123/);
  expect(sentence).not.toContain('[U+');
});

test('control: a zero-width space that is not leading is surfaced', async () => {
  // U+200B in the middle of a function name is not stripped, so visible() escapes it.
  const sentence = await describeAction(
    call(concat(utf8('cl'), utf8('​'), utf8('aim'))),
    SAFE
  );
  expect(sentence).toContain('[U+200B]');
});

test('a leading BOM before ESDTTransfer must not be swallowed', async () => {
  const sentence = await describeAction(
    call(concat(BOM, utf8('ESDTTransfer'))),
    SAFE
  );
  // Today the BOM is stripped, the endpoint reads as "ESDTTransfer", and the
  // sentence claims a token transfer that the real bytes do not perform.
  expect(sentence).toContain('[U+FEFF]');
});
