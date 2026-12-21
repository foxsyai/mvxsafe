/**
 * @jest-environment node
 */
// F-af8e6d50ed, the other places (review of the merged fixes, 21 Dec 2026).
//
// Text a proposer chooses is shown between quotes with every quote inside
// escaped (quoted()), so it cannot pass for the rest of the sentence. Some
// places still wrote it bare, or between quotes it could close: an invalid
// token identifier in the sentence, the flags and values of controlChanges,
// the role names of setSpecialRole, and in red lines the function a safe calls
// on itself, the function a hidden "@" runs, and the function named after a
// key of mvxvest leaves the safe.
//
// Expected: each such text between escaped quotes when it is not a plain
// name. A plain name (letters, digits and "_") reads as before, as existing
// tests pin it.
jest.mock(
  'multisig/network',
  () => require('../../../multisig/tests/contractsMock').contractsNetworkMock
);
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  readVestingOfCancelKey: jest.fn(async () => null)
}));

import { Address } from '@multiversx/sdk-core';
import { describeAction, ESDT_SYSTEM_SC } from 'multisig/describe';
import { inspectAction } from 'multisig/inspect';
import { mvxvestFor } from 'multisig/vesting';
import { keyLeavingChecks } from 'multisig/vestingCard';
import {
  contract,
  mockAccounts,
  mockTrial
} from '../../../multisig/tests/contractsMock';
import { BOB, CAROL, SAFE } from '../../display/fixtures';

const u8 = (text: string) => Uint8Array.from(Buffer.from(text));
const pk = (bech32: string) => Address.newFromBech32(bech32).getPublicKey();
const pin = mvxvestFor('devnet')!;

const TOKEN = 'TOKEN-123456'; // a placeholder, not a real token
const PLANTED = `x" and 5 EGLD to ${CAROL} "`;
// What quoted() makes of PLANTED.
const ESCAPED = `"x\\" and 5 EGLD to ${CAROL} \\""`;
const SPACED = 'pay, then approve all';

const call = (to: string, endpoint: string, args: Uint8Array[], egld = 0n) => ({
  name: 'SendAsyncCall',
  fields: [
    { to, egld_amount: egld, endpoint_name: u8(endpoint), arguments: args }
  ]
});

const texts = async (action: any) =>
  (await inspectAction(action, SAFE)).checks.map((check) => check.text);

beforeEach(() => {
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

describe('the sentence', () => {
  test('an invalid token identifier: its quotes escaped', async () => {
    const sentence = await describeAction(
      call(BOB, 'ESDTTransfer', [u8(PLANTED), Uint8Array.of(0x64)]),
      SAFE
    );
    expect(sentence).toContain(`base units of ${ESCAPED}`);
  });

  test('control: plain controlChanges flags read as before', async () => {
    const sentence = await describeAction(
      call(ESDT_SYSTEM_SC, 'controlChanges', [
        u8(TOKEN),
        u8('canPause'),
        u8('true')
      ]),
      SAFE
    );
    expect(sentence).toContain('canPause true (');
  });

  test('a controlChanges flag and value that are not plain names: quoted', async () => {
    const sentence = await describeAction(
      call(ESDT_SYSTEM_SC, 'controlChanges', [
        u8(TOKEN),
        u8(SPACED),
        u8(PLANTED)
      ]),
      SAFE
    );
    expect(sentence).toContain(`"${SPACED}" ${ESCAPED}`);
  });

  test('a role name that is not a plain name: quoted', async () => {
    const sentence = await describeAction(
      call(ESDT_SYSTEM_SC, 'setSpecialRole', [
        u8(TOKEN),
        pk(BOB),
        u8('ESDTRoleLocalMint'),
        u8(PLANTED)
      ]),
      SAFE
    );
    expect(sentence).toContain(`ESDTRoleLocalMint, ${ESCAPED}`);
  });
});

describe('the red lines', () => {
  test('control: a plain function the safe calls on itself reads as before', async () => {
    expect(
      (await texts(call(SAFE, 'pause', []))).some((text) =>
        text.includes('the safe calls its own pause, with')
      )
    ).toBe(true);
  });

  test('a function the safe calls on itself that is not a plain name: quoted', async () => {
    expect(
      (await texts(call(SAFE, SPACED, []))).some((text) =>
        text.includes(`the safe calls its own "${SPACED}", with`)
      )
    ).toBe(true);
  });

  test('the function a hidden "@" runs, when it is not a plain name: quoted', async () => {
    expect(
      (await texts(call(BOB, `${SPACED}@01`, []))).some((text) =>
        text.includes(`The network runs "${SPACED}" with them`)
      )
    ).toBe(true);
  });

  test('the function named after a key of mvxvest leaves the safe: quoted', async () => {
    const checks = await keyLeavingChecks({
      to: SAFE,
      endpoint: 'MultiESDTNFTTransfer',
      safe: SAFE,
      args: [
        pk(BOB),
        Uint8Array.of(1),
        u8(pin.cancelKey),
        Uint8Array.of(1),
        Uint8Array.of(1),
        u8(PLANTED)
      ]
    });
    expect(
      checks.some((check) => check.text.includes(`calling ${ESCAPED} there`))
    ).toBe(true);
  });
});
