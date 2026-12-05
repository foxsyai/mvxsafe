/**
 * @jest-environment node
 */
// FIN-CAL-01: a built-in smuggled through the raw endpoint NAME.
//
// When the multisig performs SendAsyncCall / SendTransferExecute it puts the
// action's endpoint_name on the wire RAW (not hex) and each argument hex, as
// `function@hexarg1@hexarg2...`. The receiving side splits on the first '@' to
// find the function, then hex-decodes the rest as arguments. So a rogue
// proposer who files an action with
//
//     endpoint_name = "ESDTTransfer@<hex token>@<hex amount>"   (and NO arguments)
//
// makes the chain run the ESDTTransfer built-in: the safe sends <amount> of
// <token> to the receiver. This is proven in the Go VM against the exact
// mainnet bytecode in audit-2026-12-05/calls/proofs/FIN-CAL-01.mjs (the rogue
// ends up holding the tokens, the safe short by the same amount).
//
// The card, however, keys every branch of describe.ts and inspect.ts on an
// EXACT name match (`name === 'ESDTTransfer'`, etc.). The '@' in the name
// defeats every branch: the sentence degrades to the opaque
//   "Call ESDTTransfer@544f...@64() on erd1<rogue>"
// and NOT ONE red check fires -- builtInChecks/nestedBuiltInChecks/selfCallChecks
// all miss it, and the trial as the safe simulates the real transfer and so
// reports a cheerful green "it works". The signer is shown a mysterious
// function call to the rogue's own address and nothing that says value leaves
// the safe.
//
// This is the same class as UPG-01 (which fixed `upgradeContract` as an exact
// endpoint name), but reached through the '@' separator, which the UPG-01 fix
// does not cover. The app's own CallForm refuses names outside
// /^[A-Za-z_][A-Za-z0-9_]{0,254}$/, so this never comes from mvxsafe's form;
// it comes from a rogue proposer's own tool, and the pending card is then the
// only thing standing between the smuggled transfer and a signature.
//
// Correct behaviour: a signer must be told value leaves the safe. The card
// must NOT render a built-in smuggled through the name as an opaque
// "Call ESDTTransfer@...()", and the checks must raise a loud (bad) flag that
// a built-in function with smuggled arguments runs here. The controls show the
// app already does both the moment the name is clean.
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
const hex = (text: string) => Buffer.from(text).toString('hex');

// A placeholder fungible token (not any real token id).
const TOKEN = 'TOKEN-123456';
// "ESDTTransfer" + the token and the amount as the wire carries them, all
// inside the ONE endpoint-name buffer, with no separate arguments.
const SMUGGLED = `ESDTTransfer@${hex(TOKEN)}@64`; // 0x64 = 100

const ROGUE = BOB; // a plain wallet the rogue controls
const FOREIGN = predictSafeAddress(CAROL, 7); // an ordinary contract

const action = (
  name: 'SendAsyncCall' | 'SendTransferExecute',
  to: string,
  endpoint: string,
  args: Uint8Array[]
) => ({
  name,
  fields: [
    { to, egld_amount: 0n, endpoint_name: u8(endpoint), arguments: args }
  ]
});

beforeEach(() => {
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockAccounts[FOREIGN] = contract({ owner: CAROL, hash: '22'.repeat(32) });
  // The transfer really works when the safe sends it, so the trial is green --
  // exactly what makes the card reassuring.
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

describe('control: a clean ESDTTransfer is named and understood', () => {
  test('an ordinary ESDTTransfer is spelled out as value leaving the safe', async () => {
    const sentence = await describeAction(
      action('SendAsyncCall', ROGUE, 'ESDTTransfer', [u8(TOKEN), u8('\x64')]),
      SAFE
    );
    // The app CAN say what a transfer does when the name is clean.
    expect(sentence).toMatch(/^Send /);
    expect(sentence).toMatch(new RegExp(TOKEN));
    expect(sentence).not.toMatch(/^Call ESDTTransfer/);
  });

  test('an ordinary call to a foreign contract raises no built-in alarm', async () => {
    const checks = (
      await inspectAction(
        action('SendAsyncCall', FOREIGN, 'setFee', [u8('\x0a')]),
        SAFE
      )
    ).checks;
    // The new alarm this finding asks for must be specific: a benign call to a
    // contract the safe does not own gets only the ownership warning, no "bad".
    expect(checks.some((c) => c.tone === 'bad')).toBe(false);
  });
});

describe('a built-in smuggled through the endpoint name', () => {
  for (const name of ['SendAsyncCall', 'SendTransferExecute'] as const) {
    test(`${name}: the sentence must reveal the transfer, not show an opaque call`, async () => {
      const sentence = await describeAction(
        action(name, ROGUE, SMUGGLED, []),
        SAFE
      );
      // Today: "Call ESDTTransfer@544f4b454e2d313233343536@64() on erd1...".
      // The signer must not be shown the built-in as if it were a function name.
      expect(sentence).not.toMatch(/^Call ESDTTransfer@/);
    });

    test(`${name}: the checks must flag a built-in with smuggled arguments (bad)`, async () => {
      const checks = (
        await inspectAction(action(name, ROGUE, SMUGGLED, []), SAFE)
      ).checks;
      const flagged = checks.some(
        (c) =>
          c.tone === 'bad' &&
          /built-in|ESDTTransfer|@|smuggl|leaves the safe|moves/i.test(c.text)
      );
      expect(flagged).toBe(true);
    });
  }
});
