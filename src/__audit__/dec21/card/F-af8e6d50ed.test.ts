/**
 * @jest-environment node
 */
// F-af8e6d50ed and X-e6b386f494 (audit of 21 Dec 2026): a function name no
// contract can have, chosen by a proposer who files the action with a tool of
// their own.
//
// mvxsafe's own form refuses any name outside /^[A-Za-z_][A-Za-z0-9_]{0,254}$/
// (CallForm.tsx, legacyCalls.js buildProposeCall). A name read back from the
// chain was never held to that rule: describeCallOf wrote it through visible(),
// which keeps every printable ASCII character, spaces, parentheses and dots
// included, and the sentence put it first:
//
//   endpoint_name = "claimRewards() on erd1<known contract>. Note: ("
//   to            = a wallet of the proposer, 100 EGLD
//
// read "Call claimRewards() on erd1<known contract>. Note: (() on erd1<wallet>,
// sending 100 EGLD with it": a harmless call to a known contract, with the
// real receiver and amount only after the injected text. inspectCall had no
// check for such a name either, no hold, and no word that the receiver is a
// wallet, where no function runs.
//
// Expected: the real receiver and amount come first, the name is shown between
// quotes, the sentence ends with the "do not sign" warning, a red line holds
// Sign, and a call with a function to a wallet is said to be one.
jest.mock(
  'multisig/network',
  () => require('../../../multisig/tests/contractsMock').contractsNetworkMock
);

import { describeAction } from 'multisig/describe';
import { inspectAction } from 'multisig/inspect';
import { predictSafeAddress } from 'multisig/legacyCalls';
import {
  contract,
  mockAccounts,
  mockTrial
} from '../../../multisig/tests/contractsMock';
import { BOB, CAROL, SAFE } from '../../display/fixtures';

const u8 = (text: string) => Uint8Array.from(Buffer.from(text));

const ROGUE = BOB; // a plain wallet the proposer controls
const KNOWN = predictSafeAddress(CAROL, 7); // a contract the board knows
const EGLD = 100n * 10n ** 18n;
const INJECTED = `claimRewards() on ${KNOWN}. Note: (`;
const DO_NOT_SIGN = 'Do not sign without checking it in the explorer.';

const action = (
  name: 'SendAsyncCall' | 'SendTransferExecute',
  to: string,
  endpoint: string,
  args: Uint8Array[] = [],
  egld = EGLD
) => ({
  name,
  fields: [
    { to, egld_amount: egld, endpoint_name: u8(endpoint), arguments: args }
  ]
});

const red = (checks: { tone: string; advisory?: boolean }[]) =>
  checks.filter((check) => check.tone === 'bad' && !check.advisory);

beforeEach(() => {
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockAccounts[KNOWN] = contract({ owner: SAFE, hash: '22'.repeat(32) });
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

describe('control: a name a contract can have', () => {
  test('is written as a call, with no red line and no hold', async () => {
    const clean = action('SendAsyncCall', KNOWN, 'claimRewards', [], 0n);
    expect(await describeAction(clean, SAFE)).toBe(
      `Call claimRewards() on ${KNOWN}`
    );
    const inspection = await inspectAction(clean, SAFE);
    expect(red(inspection.checks)).toEqual([]);
    expect(inspection.hold).toBeUndefined();
  });
});

describe('F-af8e6d50ed: the sentence with a name no contract can have', () => {
  for (const name of ['SendAsyncCall', 'SendTransferExecute'] as const) {
    test(`${name}: the real receiver and amount come before the name, which is quoted`, async () => {
      const sentence = await describeAction(
        action(name, ROGUE, INJECTED),
        SAFE
      );
      expect(sentence).not.toMatch(/^Call claimRewards\(\) on erd1/);
      const receiver = sentence.indexOf(ROGUE);
      const amount = sentence.indexOf('100 EGLD');
      const injected = sentence.indexOf('claimRewards');
      expect(receiver).toBeGreaterThanOrEqual(0);
      expect(amount).toBeGreaterThan(receiver);
      expect(injected).toBeGreaterThan(amount);
      expect(sentence).toContain(`"${INJECTED}"`);
      expect(sentence.endsWith(DO_NOT_SIGN)).toBe(true);
    });
  }

  test('a quote inside the name is escaped, so it cannot close the quotes', async () => {
    const sentence = await describeAction(
      action('SendAsyncCall', ROGUE, 'a" then call b("'),
      SAFE
    );
    expect(sentence).toContain('"a\\" then call b(\\""');
  });
});

describe('X-e6b386f494: the checks of a name no contract can have', () => {
  for (const name of ['SendAsyncCall', 'SendTransferExecute'] as const) {
    test(`${name}: a red line on the name holds Sign`, async () => {
      const inspection = await inspectAction(
        action(name, ROGUE, INJECTED),
        SAFE
      );
      expect(
        red(inspection.checks).some((check: any) =>
          /function name/i.test(check.text)
        )
      ).toBe(true);
      expect(inspection.hold).toBe(true);
    });
  }

  test('a function called on a wallet is said to go to a wallet', async () => {
    const inspection = await inspectAction(
      action('SendAsyncCall', ROGUE, 'claimRewards'),
      SAFE
    );
    expect(
      inspection.checks.some(
        (check: any) =>
          check.tone !== 'ok' && /wallet, not a contract/.test(check.text)
      )
    ).toBe(true);
  });

  test('control: a token sent to a wallet gets no wallet line', async () => {
    const inspection = await inspectAction(
      action(
        'SendAsyncCall',
        ROGUE,
        'ESDTTransfer',
        [u8('TOKEN-123456'), Uint8Array.of(0x64)],
        0n
      ),
      SAFE
    );
    expect(
      inspection.checks.some((check: any) =>
        /wallet, not a contract/.test(check.text)
      )
    ).toBe(false);
  });
});
