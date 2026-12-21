/**
 * @jest-environment node
 */
// X-1a24c64c4c (audit of 21 Dec 2026): a call to a contract address that
// holds no code.
//
// The propose form refuses it ("There is no contract at this address",
// CallForm noCode), and an upgrade or a deploy whose source holds no code is
// said in red. A call read back from the chain was not: inspectCall said the
// contract's owner only when the account had a code hash, and nothing at all
// when it had none or could not be read. A contract address is worked out from
// its deployer and nonce, so a proposer can name the address of a contract
// they deploy after the signatures, with the safe's EGLD.
//
// Expected: a red line that there is no contract at the address, with Sign
// held; a warning when the account could not be read.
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
const OWNED = predictSafeAddress(CAROL, 7);
const EMPTY = predictSafeAddress(CAROL, 9); // a contract not deployed yet

const call = (to: string) => ({
  name: 'SendAsyncCall',
  fields: [
    {
      to,
      egld_amount: 10n ** 18n,
      endpoint_name: u8('deposit'),
      arguments: []
    }
  ]
});

const red = (checks: { tone: string; text: string; advisory?: boolean }[]) =>
  checks.filter((check) => check.tone === 'bad' && !check.advisory);

beforeEach(() => {
  mockFailing.clear();
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockAccounts[OWNED] = contract({ owner: SAFE, hash: '22'.repeat(32) });
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

test('control: a contract with code is not said empty, and nothing holds', async () => {
  const inspection = await inspectAction(call(OWNED), SAFE);
  expect(
    inspection.checks.some((check) => /no contract at/i.test(check.text))
  ).toBe(false);
  expect(inspection.hold).toBeUndefined();
});

test('an address with no code is said in red, and Sign is held', async () => {
  const inspection = await inspectAction(call(EMPTY), SAFE);
  expect(
    red(inspection.checks).some((check) => /no contract at/i.test(check.text))
  ).toBe(true);
  expect(inspection.hold).toBe(true);
});

test('an account that could not be read is said, not passed over', async () => {
  mockFailing.add(`/accounts/${EMPTY}`);
  const inspection = await inspectAction(call(EMPTY), SAFE);
  expect(
    inspection.checks.some(
      (check) => check.tone !== 'ok' && /could not be read/i.test(check.text)
    )
  ).toBe(true);
});
