/**
 * @jest-environment node
 */
// deleteContract, run by the network for a contract's owner, destroys it
// (audit FIN-SGN-06, checked on devnet 5 Dec 2026): refused by the form, red on
// the card, said for what it does. And an action id the contract reads with
// any number of leading zero bytes is read the same way here (FIN-SGN-04).
jest.mock(
  'multisig/network',
  () => require('./contractsMock').contractsNetworkMock
);

import { describeAction } from 'multisig/describe';
import { inspectAction } from 'multisig/inspect';
import { builtInRefusal, predictSafeAddress } from 'multisig/legacyCalls';
import { CAROL, SAFE } from '../../__audit__/display/fixtures';
import { contract, mockAccounts, mockCode, mockTrial } from './contractsMock';

const u8 = (text: string) => Uint8Array.from(Buffer.from(text));
const DO_NOT_SIGN = 'Do not sign without checking it in the explorer.';
const OWNED = predictSafeAddress(CAROL, 11);

const call = (to: string, endpoint: string, args: Uint8Array[] = []) => ({
  name: 'SendAsyncCall',
  fields: [
    { to, egld_amount: 0n, endpoint_name: u8(endpoint), arguments: args }
  ]
});
const padded = (value: number, bytes: number) => {
  const out = new Uint8Array(bytes);
  out[bytes - 1] = value;
  return out;
};

beforeEach(() => {
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockAccounts[OWNED] = contract({ owner: SAFE, hash: mockCode('owned') });
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

describe('deleteContract', () => {
  test('the form refuses it', () => {
    expect(builtInRefusal('deleteContract')).toMatch(
      /destroys the contract it is sent to for good/
    );
  });

  test('on a contract the safe owns: said and red', async () => {
    const action = call(OWNED, 'deleteContract');
    expect(await describeAction(action, SAFE)).toBe(
      `Destroy the contract ${OWNED} for good: the network deletes its code and storage, and whatever it still holds may be lost with it. ${DO_NOT_SIGN}`
    );
    const { checks } = await inspectAction(action, SAFE);
    expect(
      checks.filter((check) => check.tone === 'bad').map((check) => check.text)
    ).toEqual([
      'This destroys the contract for good: the network deletes its code and storage, and whatever it still holds may be lost with it. It cannot be undone. mvxsafe never proposes it.'
    ]);
  });

  test('on the safe itself: said as THIS SAFE', async () => {
    const action = call(SAFE, 'deleteContract');
    expect(await describeAction(action, SAFE)).toMatch(
      new RegExp(`^Destroy THIS SAFE \\(${SAFE}\\) for good`)
    );
    const { checks } = await inspectAction(action, SAFE);
    expect(
      checks.some(
        (check) =>
          check.tone === 'bad' && /^This destroys THIS SAFE/.test(check.text)
      )
    ).toBe(true);
  });
});

describe('an action id with leading zero bytes', () => {
  test.each([1, 4, 5, 8, 32])(
    'performAction(3) in %p bytes is translated',
    async (bytes) => {
      expect(
        await describeAction(
          call(SAFE, 'performAction', [padded(3, bytes)]),
          SAFE
        )
      ).toMatch(/^Have this safe carry out action #3 on the board's behalf/);
    }
  );

  test('one larger than the contract reads stays raw', async () => {
    const tooLarge = Uint8Array.of(1, 0, 0, 0, 1); // 2^32 + 1
    expect(await describeAction(call(SAFE, 'sign', [tooLarge]), SAFE)).toMatch(
      /^Call sign\(/
    );
  });
});
