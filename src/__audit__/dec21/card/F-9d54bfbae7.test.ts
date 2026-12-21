/**
 * @jest-environment node
 */
// F-9d54bfbae7, F-18fd23f2eb, X-0cb9bb7a81 and X-d24830a698 (audit of 21 Dec
// 2026): a "@" in the function a token transfer calls after it.
//
// FIN-CAL-01 (5 Dec 2026) made the card split the action's own function name
// at "@", say the call that results and hold Sign. The function named AFTER a
// token transfer (ESDTTransfer's third argument, ESDTNFTTransfer's fifth,
// MultiESDTNFTTransfer's after its tokens) was never split: wireCall returned
// at once because the outer name "ESDTTransfer" has no "@", nestedBuiltInChecks
// compared the whole "ChangeOwnerAddress@<hex>" with the built-ins and found
// none, no line was red and Sign was not held. The node builds the call after
// the transfer as that raw name, "@" and hex arguments, and on the same-shard
// path splits it at "@" again (mx-chain-vm-go execution.go,
// isSCExecutionAfterBuiltInFunc; see .audit/2026-12-21/node-at-fact.md).
//
// Expected: the sentence shows the name between quotes AND the call a node can
// split it into, ends with the "do not sign" warning, and a red line holds
// Sign; a built-in named by the split part gets its red line too. The same for
// a name after the transfer that no contract can have, with no "@" in it.
jest.mock(
  'multisig/network',
  () => require('../../../multisig/tests/contractsMock').contractsNetworkMock
);

import { Address } from '@multiversx/sdk-core';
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
const raw = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));

const TOKEN = 'TOKEN-123456'; // a placeholder, not a real token
const ROGUE = BOB;
const ROGUE_HEX = new Address(ROGUE).toHex();
const OWNED = predictSafeAddress(CAROL, 7); // a contract the safe owns
const OWNED_KEY = raw(new Address(OWNED).toHex());
const DO_NOT_SIGN = 'Do not sign without checking it in the explorer.';

const HAND_OVER = `ChangeOwnerAddress@${ROGUE_HEX}`;
const REPLACE = 'upgradeContract@0061736d01000000@0100';

const call = (to: string, endpoint: string, args: Uint8Array[]) => ({
  name: 'SendAsyncCall',
  fields: [
    { to, egld_amount: 0n, endpoint_name: u8(endpoint), arguments: args }
  ]
});

/** ESDTTransfer of 100 TOKEN to the owned contract, calling `after` there. */
const esdtTransfer = (after: string, rest: Uint8Array[] = []) =>
  call(OWNED, 'ESDTTransfer', [
    u8(TOKEN),
    Uint8Array.of(0x64),
    u8(after),
    ...rest
  ]);

/** ESDTNFTTransfer the safe runs on itself, to the owned contract. */
const nftTransfer = (after: string) =>
  call(SAFE, 'ESDTNFTTransfer', [
    u8(TOKEN),
    Uint8Array.of(1),
    Uint8Array.of(1),
    OWNED_KEY,
    u8(after)
  ]);

/** MultiESDTNFTTransfer the safe runs on itself, one token, to the owned contract. */
const multiTransfer = (after: string) =>
  call(SAFE, 'MultiESDTNFTTransfer', [
    OWNED_KEY,
    Uint8Array.of(1),
    u8(TOKEN),
    new Uint8Array(0),
    Uint8Array.of(0x64),
    u8(after)
  ]);

const red = (checks: { tone: string; text: string; advisory?: boolean }[]) =>
  checks.filter((check) => check.tone === 'bad' && !check.advisory);

beforeEach(() => {
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockAccounts[OWNED] = contract({ owner: SAFE, hash: '22'.repeat(32) });
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

describe('controls: a clean name after the transfer', () => {
  test('an ordinary function after ESDTTransfer: no red line, no hold', async () => {
    const action = esdtTransfer('deposit');
    expect(await describeAction(action, SAFE)).toMatch(
      new RegExp(`^Send .* to ${OWNED}, then call deposit\\(\\) there$`)
    );
    const inspection = await inspectAction(action, SAFE);
    expect(red(inspection.checks)).toEqual([]);
    expect(inspection.hold).toBeUndefined();
  });

  test('ChangeOwnerAddress named cleanly after the transfer is red (SEE-03)', async () => {
    const inspection = await inspectAction(
      esdtTransfer('ChangeOwnerAddress', [raw(ROGUE_HEX)]),
      SAFE
    );
    expect(
      red(inspection.checks).some((check) =>
        /ChangeOwnerAddress, a built-in/.test(check.text)
      )
    ).toBe(true);
  });
});

const cases = [
  ['ESDTTransfer', esdtTransfer(HAND_OVER), 'ChangeOwnerAddress'],
  ['ESDTTransfer', esdtTransfer(REPLACE), 'upgradeContract'],
  ['ESDTNFTTransfer', nftTransfer('deleteContract@'), 'deleteContract'],
  ['MultiESDTNFTTransfer', multiTransfer(HAND_OVER), 'ChangeOwnerAddress']
] as const;

describe('a "@" in the function called after a token transfer', () => {
  for (const [transfer, action, builtIn] of cases) {
    test(`${transfer} then ${builtIn}@...: a red line on the "@" holds Sign`, async () => {
      const inspection = await inspectAction(action, SAFE);
      expect(
        red(inspection.checks).some((check) => /"@"/.test(check.text))
      ).toBe(true);
      expect(inspection.hold).toBe(true);
    });

    test(`${transfer} then ${builtIn}@...: the built-in the split part names is red`, async () => {
      const inspection = await inspectAction(action, SAFE);
      expect(
        red(inspection.checks).some(
          (check) => check.text.includes(builtIn) && /built-in/.test(check.text)
        )
      ).toBe(true);
    });

    test(`${transfer} then ${builtIn}@...: the sentence says the split call and do not sign`, async () => {
      const sentence = await describeAction(action, SAFE);
      expect(sentence).toContain(`${builtIn}(`);
      expect(sentence).toMatch(/"@"/);
      expect(sentence.endsWith(DO_NOT_SIGN)).toBe(true);
    });
  }

  test('the split call carries the address hidden in the name', async () => {
    const sentence = await describeAction(esdtTransfer(HAND_OVER), SAFE);
    expect(sentence).toContain(`ChangeOwnerAddress(${ROGUE})`);
  });
});

describe('a name after the transfer that no contract can have', () => {
  test('is quoted, said do not sign, and holds Sign', async () => {
    const action = esdtTransfer('deposit() then');
    const sentence = await describeAction(action, SAFE);
    expect(sentence).toContain('"deposit() then"');
    expect(sentence.endsWith(DO_NOT_SIGN)).toBe(true);
    const inspection = await inspectAction(action, SAFE);
    expect(red(inspection.checks).length).toBeGreaterThan(0);
    expect(inspection.hold).toBe(true);
  });
});

describe('the split part of a name after the transfer', () => {
  test('is quoted in every line when no contract can have it', async () => {
    const injected = 'x. It is safe to sign. y';
    const action = esdtTransfer(`${injected}@aa`);
    const sentence = await describeAction(action, SAFE);
    const inspection = await inspectAction(action, SAFE);
    for (const text of [
      sentence,
      ...inspection.checks.map((check) => check.text)
    ]) {
      const bare = text.split(injected).length - 1;
      const inQuotes = text.split(`"${injected}`).length - 1;
      expect(bare).toBe(inQuotes);
    }
    expect(inspection.hold).toBe(true);
  });
});
