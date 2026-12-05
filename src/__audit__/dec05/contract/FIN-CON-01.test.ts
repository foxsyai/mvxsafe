/**
 * @jest-environment node
 *
 * FIN-CON-01: lowering the quorum can carry a pending action over its
 * threshold without a single new signature, and the card of the
 * "Change the number of signatures needed to N" action does not say so.
 *
 * Contract fact (legacy mx-contracts-rs multisig, the exact bytecode in
 * public/contracts/multisig.wasm): quorum_reached(action) is
 * `valid signer count >= quorum`, read against the quorum *now*. performAction
 * of a ChangeQuorum writes the new quorum and nothing else. So the instant a
 * ChangeQuorum to a lower number is carried out, every pending action that
 * already holds that many valid signatures becomes performable by any single
 * board member or proposer -- no new signature, no second look. This is the
 * same shape as FND-01 (a re-added member's revived signatures): a membership
 * action that completes a drain already signed. The mechanism on the exact
 * bytecode is in audit-2026-12-05/contract/scenarios/quorum-lowering.scen.json.
 *
 * reads.ts already cross-references pending signatures for seat changes:
 * withSeatChecks tells the signer which pending actions a re-add revives and
 * which "could then be carried out at once" (FND-01). But withSeatChecks only
 * runs for an entry with a `subject` (Add/Remove a user). ChangeQuorum has no
 * subject, membershipNote warns only on next<1 / next>board / next===board,
 * and inspectAction raises a red check on ChangeQuorum only when next<1. So
 * "Change the quorum to 2" while a transfer sits at 2 valid signatures is shown
 * with nothing about that transfer at all: the board is asked to lower the bar
 * without being told what is already sitting on the other side of it.
 *
 * Correct behaviour, asserted here: the card of a ChangeQuorum names every
 * pending action that would reach the new quorum once it is carried out, and
 * is red when one of them becomes performable at once -- exactly as the re-add
 * card does. The controls show the app stays silent when nothing crosses.
 */
jest.mock(
  'multisig/network',
  () => require('../../display/fixtures').networkMock
);

import { Address } from '@multiversx/sdk-core';
import { readPendingActions } from 'multisig/reads';
import { ALICE, BOB, CAROL, SAFE, useChain } from '../../display/fixtures';

// An off-board address the transfer would pay: who it pays is irrelevant to
// the signature counting; it only has to be identifiable as #1.
const PAYEE = new Address(new Uint8Array(32).fill(7)).toBech32();

// A 3-of-3 board. #1 is a transfer that already holds `transferSigners` valid
// signatures; #2 lowers the quorum to `target`.
const chain = (target: number, transferSigners: string[]) => ({
  quorum: 3,
  board: [ALICE, BOB, CAROL],
  pending: [
    {
      id: 1,
      action: {
        kind: 'SendTransferExecute' as const,
        to: PAYEE,
        egld: 10n ** 18n
      },
      signers: transferSigners
    },
    {
      id: 2,
      action: { kind: 'ChangeQuorum' as const, quorum: target },
      signers: [ALICE]
    }
  ]
});

const textOf = (action: { description: string; checks?: { text: string }[] }) =>
  [
    action.description,
    ...(action.checks ?? []).map((check) => check.text)
  ].join(' ');

test('control: the transfer sits at 2 valid signatures, short of the quorum of 3', async () => {
  useChain(chain(2, [ALICE, BOB]));
  const list = await readPendingActions(SAFE);
  const transfer = list.find((action) => action.actionId === 1)!;
  expect(transfer.signerCount).toBe(2);
  expect(transfer.quorumReached).toBe(false);
});

test('control: lowering to a number the transfer still does not reach carries no such warning', async () => {
  // Same "Change the quorum to 2", but #1 holds only one valid signature, so
  // after the change #1 still has 1 < 2 and nothing becomes performable.
  useChain(chain(2, [ALICE]));
  const list = await readPendingActions(SAFE);
  const change = list.find((action) => action.actionId === 2)!;
  expect(textOf(change)).not.toMatch(/#1/);
  expect((change.checks ?? []).some((check) => check.tone === 'bad')).toBe(
    false
  );
});

test('lowering the quorum names the pending action it would carry over its threshold, in red', async () => {
  // #1 holds 2 valid signatures; "Change the quorum to 2" makes it performable
  // the instant it is carried out, with no new signature on #1.
  useChain(chain(2, [ALICE, BOB]));
  const list = await readPendingActions(SAFE);
  const change = list.find((action) => action.actionId === 2)!;
  const text = textOf(change);
  // It names the action that would then reach its quorum...
  expect(text).toMatch(/#1/);
  expect(text).toMatch(/signature|carried out|quorum/i);
  // ...and it is red, because #1 becomes performable the moment this is done.
  expect(
    (change.checks ?? []).some(
      (check) => check.tone === 'bad' && /#1/.test(check.text)
    )
  ).toBe(true);
});
