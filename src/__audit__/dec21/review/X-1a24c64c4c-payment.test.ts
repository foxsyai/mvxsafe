/**
 * @jest-environment node
 */
// X-1a24c64c4c, a plain token payment (re-review of the merged fixes, 21 Dec
// 2026).
//
// The no-code line holds Sign when the address an action calls holds no code,
// since whatever is deployed there later would run. It held a plain
// ESDTTransfer with nothing after the tokens too: "the call would run it.
// mvxsafe never proposes such a call", both false, on exactly what Send token
// builds for a recipient that is a contract address. No function runs there:
// it is a payment, as plain EGLD to such an address is.
//
// Expected: no line and no hold for tokens with nothing after them, also when
// the account could not be read; the red line and the hold when a function is
// named after the tokens.
const mockFailing = new Set<string>();
jest.mock('multisig/network', () => {
  const base =
    require('../../../multisig/tests/contractsMock').contractsNetworkMock;
  return {
    ...base,
    api: async (path: string) => {
      if (mockFailing.has(path)) throw new Error('503');
      return base.api(path);
    }
  };
});

import { inspectAction } from 'multisig/inspect';
import { predictSafeAddress } from 'multisig/legacyCalls';
import {
  contract,
  mockAccounts,
  mockTrial
} from '../../../multisig/tests/contractsMock';
import { CAROL, SAFE } from '../../display/fixtures';

const u8 = (text: string) => Uint8Array.from(Buffer.from(text));

const TOKEN = 'TOKEN-123456'; // a placeholder, not a real token
const EMPTY = predictSafeAddress(CAROL, 9); // a contract not deployed yet

const esdtTransfer = (to: string, after: string[]) => ({
  name: 'SendAsyncCall',
  fields: [
    {
      to,
      egld_amount: 0n,
      endpoint_name: u8('ESDTTransfer'),
      arguments: [u8(TOKEN), Uint8Array.of(0x64), ...after.map(u8)]
    }
  ]
});

const saysNoContract = (checks: { text: string }[]) =>
  checks.some((check) => /no contract at/i.test(check.text));

beforeEach(() => {
  mockFailing.clear();
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

test('control: a function after the tokens at an address with no code is red and held', async () => {
  const inspection = await inspectAction(
    esdtTransfer(EMPTY, ['deposit']),
    SAFE
  );
  expect(saysNoContract(inspection.checks)).toBe(true);
  expect(inspection.hold).toBe(true);
});

test('tokens with nothing after them to an address with no code: a payment, no line, nothing held', async () => {
  const inspection = await inspectAction(esdtTransfer(EMPTY, []), SAFE);
  expect(saysNoContract(inspection.checks)).toBe(false);
  expect(
    inspection.checks.some((check) =>
      /mvxsafe never proposes such a call/.test(check.text)
    )
  ).toBe(false);
  expect(inspection.hold).toBeUndefined();
});

test('tokens with nothing after them to an account that could not be read: nothing held', async () => {
  mockFailing.add(`/accounts/${EMPTY}`);
  const inspection = await inspectAction(esdtTransfer(EMPTY, []), SAFE);
  expect(inspection.hold).toBeUndefined();
  expect(inspection.failed).toBeUndefined();
});
