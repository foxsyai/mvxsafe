/**
 * @jest-environment node
 */
// X-1a24c64c4c, two controls (final check of the merged fixes, 21 Dec 2026).
//
// The no-code line holds Sign only where a function runs at an address that
// holds no code. A plain payment runs nothing there: plain EGLD with no
// function, and tokens with nothing after them. A plain token payment to an
// account that could not be read is said in amber, not held.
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

const asyncCall = (
  to: string,
  endpoint: string,
  args: Uint8Array[],
  egld: bigint
) => ({
  name: 'SendAsyncCall',
  fields: [
    { to, egld_amount: egld, endpoint_name: u8(endpoint), arguments: args }
  ]
});

beforeEach(() => {
  mockFailing.clear();
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

test('plain EGLD with no function to an address with no code: no line, nothing held', async () => {
  const inspection = await inspectAction(
    asyncCall(EMPTY, '', [], 10n ** 18n),
    SAFE
  );
  expect(
    inspection.checks.some((check) => /no contract at/i.test(check.text))
  ).toBe(false);
  expect(inspection.hold).toBeUndefined();
});

test('a plain token payment to an account that could not be read: amber, not held', async () => {
  mockFailing.add(`/accounts/${EMPTY}`);
  const inspection = await inspectAction(
    asyncCall(EMPTY, 'ESDTTransfer', [u8(TOKEN), Uint8Array.of(0x64)], 0n),
    SAFE
  );
  const unread = inspection.checks.filter((check) =>
    /could not be read/i.test(check.text)
  );
  expect(unread.length).toBeGreaterThan(0);
  expect(unread.every((check) => check.tone === 'warn')).toBe(true);
  expect(inspection.hold).toBeUndefined();
  expect(inspection.failed).toBeUndefined();
});
