/**
 * @jest-environment node
 *
 * FIN-SGN-04 (medium): the RED-06 fix is got round by padding the action id.
 *
 * RED-06 (1 Nov 2026): a call on the safe itself to sign(2) was described only
 * as "Call sign(2) on this safe itself". The fix translates it into "Have this
 * safe approve action #2 on the board's behalf, a signature that counts toward
 * its quorum", so an honest member knows that signing it casts the safe's own
 * vote on action #2.
 *
 * The translation hangs on `actionIdOf` (describe.ts:552):
 *   args.length === 1 && args[0].length <= 4 ? bytesToBigInt(args[0]) : null
 * The contract decodes the action id as a usize and accepts it zero-padded to
 * any length (proven read-only on devnet: getActionData with the id padded to
 * 5, 8, 9 and 32 bytes all return action #1's data). So a rogue proposer pads
 * the id to 5+ bytes: `actionIdOf` returns null, the translation is skipped,
 * and the sentence falls back to the exact wording RED-06 replaced — or worse,
 * at 32 bytes the id is rendered as a bech32 address and vanishes entirely.
 *
 * The "call on the safe itself" red check still fires, so a careful signer is
 * still warned to check it; but the specific explanation RED-06 added, of what
 * the self-call does, is defeated.
 *
 * Correct behaviour, asserted here: sign/unsign/performAction/discardAction on
 * the safe itself are translated whatever the id's byte length, as long as the
 * contract would accept it.
 */
jest.mock(
  'multisig/network',
  () => require('../../display/fixtures').networkMock
);

import { describeAction } from 'multisig/describe';
import { SAFE, utf8 } from '../../display/fixtures';

// The action id 2, encoded as the contract still accepts it: zero-padded.
const padded = (value: number, bytes: number) => {
  const out = new Uint8Array(bytes);
  out[bytes - 1] = value;
  return out;
};

const signSelf = (idArg: Uint8Array) => ({
  name: 'SendAsyncCall',
  fields: [
    {
      to: SAFE,
      egld_amount: 0n,
      endpoint_name: utf8('sign'),
      arguments: [idArg]
    }
  ]
});

test('control: sign(2) with a one-byte id names the action and its effect', async () => {
  const sentence = await describeAction(signSelf(padded(2, 1)), SAFE);
  expect(sentence).toMatch(/#2\b/);
  expect(sentence).toMatch(/approve|signature|behalf/i);
});

test('sign(2) with a five-byte id is translated the same way', async () => {
  const sentence = await describeAction(signSelf(padded(2, 5)), SAFE);
  expect(sentence).toMatch(/#2\b/);
  expect(sentence).toMatch(/approve|signature|behalf/i);
});

test('sign(2) with a 32-byte id is not rendered as an address', async () => {
  const sentence = await describeAction(signSelf(padded(2, 32)), SAFE);
  // Today: "Call sign(erd1qqq...qpq4400u6) on this safe itself" — id hidden.
  expect(sentence).not.toMatch(/erd1/);
  expect(sentence).toMatch(/#2\b/);
});
