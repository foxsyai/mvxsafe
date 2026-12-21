/**
 * @jest-environment node
 */
// F-fe2bfa5e53, the reason of a trial before signing (review of the merged
// fixes, 21 Dec 2026).
//
// The fix cleans every reason a transaction's toast shows: no control or
// format character (U+202E turns the text after it around) and at most 200
// characters. settleGas, which tries a transaction before the wallet is
// asked, put the network's words into its GasError with only the spaces
// collapsed, and explainWalletFailure shows a GasError's message as it is, so
// a contract's words reached the page raw and uncut.
//
// Expected: the same cleaning on the reason settleGas repeats, whether the
// network refused or did not answer.
import { Address, Transaction } from '@multiversx/sdk-core';
import { GasError, settleGas } from 'multisig/gas';
import { explainWalletFailure } from 'multisig/walletFailure';
import { BOB, SAFE } from '../../display/fixtures';

const transaction = () =>
  new Transaction({
    sender: Address.newFromBech32(BOB),
    receiver: Address.newFromBech32(SAFE),
    value: 0n,
    gasLimit: 0n,
    chainID: '1',
    data: new TextEncoder().encode('sign@03')
  });

const failureOf = async (words: string): Promise<GasError> => {
  const provider = {
    estimateTransactionCost: async () => {
      throw new Error(words);
    }
  };
  try {
    await settleGas(transaction(), { provider });
  } catch (error) {
    return error as GasError;
  }
  throw new Error('settleGas did not fail');
};

const FORMAT = /[\p{Cc}\p{Cf}]/u;
const LONG = 'x'.repeat(5000);

let quiet: jest.SpyInstance;
beforeEach(() => {
  quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => quiet.mockRestore());

test('control: a short plain reason is repeated as it is', async () => {
  const failure = await failureOf('execution failed: not enough funds');
  expect(failure).toBeInstanceOf(GasError);
  expect(failure.message).toContain('execution failed: not enough funds');
});

test('a refusal: no format character and no more than 200 characters of the reason', async () => {
  const failure = await failureOf(
    `execution failed: \u202Edesrever si siht\u202C ${LONG}`
  );
  expect(failure.refused).toBe(true);
  expect(failure.message).not.toMatch(FORMAT);
  expect(failure.message.length).toBeLessThan(400);
  const shown = explainWalletFailure(failure, 'The proposal');
  expect(shown).not.toMatch(FORMAT);
  expect(shown.length).toBeLessThan(400);
});

test('no answer: no format character and no more than 200 characters of the reason', async () => {
  const failure = await failureOf(`gateway \u2066down\u2069\u0007 ${LONG}`);
  expect(failure.refused).toBe(false);
  expect(failure.message).not.toMatch(FORMAT);
  expect(failure.message.length).toBeLessThan(400);
});

test('a reason the cut would leave the refusal words past: still a refusal', async () => {
  const failure = await failureOf(`${'y'.repeat(300)} execution failed`);
  expect(failure.refused).toBe(true);
});
