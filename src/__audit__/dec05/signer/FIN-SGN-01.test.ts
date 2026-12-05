/**
 * @jest-environment node
 *
 * FIN-SGN-01 (medium): lowering the quorum arms pending actions at once, and
 * the ChangeQuorum card says nothing about it.
 *
 * The sister of FND-01 (1 Nov 2026), which pinned that a seat change
 * (AddBoardMember / AddProposer / RemoveUser) revives or stops a former
 * signer's signatures and the card must name the pending actions that reach
 * their quorum as a result. That fix (reads.ts `withSeatChecks`) runs only for
 * actions with a `subject`, i.e. the three membership actions. ChangeQuorum has
 * no subject, so it is skipped, and `membershipNote` says only whether the new
 * quorum is 0, above the board or equal to it. Nothing tells a signer that
 * LOWERING the quorum makes a pending action executable.
 *
 * Contract fact (multisig_perform.rs `quorum_reached`): an action is carried
 * out when `getActionValidSignerCount >= getQuorum`. Lower the quorum and every
 * pending action already holding that many signatures is ready at once.
 *
 * Scenario: board Alice, Bob, Carol, quorum 2.
 *   #1  SendTransferExecute 1 EGLD to a stranger, signed by Carol  (1 of 2)
 *   #2  ChangeQuorum to 1, signed by Carol                         (1 of 2)
 * A rogue proposer wants #1. An honest member reads #2, "Change the number of
 * signatures needed to 1", and signs it (2 of 2). As soon as #2 is carried out
 * the quorum is 1, #1 (1 signature) is ready, and the rogue carries it out. The
 * honest member was never told #2 arms #1.
 *
 * Correct behaviour, asserted here: the card of a ChangeQuorum that lowers the
 * quorum names every pending action that would then reach the new quorum, and
 * is red when one would become executable.
 */
jest.mock(
  'multisig/network',
  () => require('../../display/fixtures').networkMock
);

import { Address } from '@multiversx/sdk-core';
import { readPendingActions } from 'multisig/reads';
import { ALICE, BOB, CAROL, SAFE, useChain } from '../../display/fixtures';

const STRANGER = new Address(new Uint8Array(32).fill(7)).toBech32();
const send = {
  kind: 'SendTransferExecute' as const,
  to: STRANGER,
  egld: 10n ** 18n
};

const textOf = (action: { description: string; checks?: { text: string }[] }) =>
  [
    action.description,
    ...(action.checks ?? []).map((check) => check.text)
  ].join(' ');

const cardOf = async (id: number) =>
  (await readPendingActions(SAFE)).find((action) => action.actionId === id)!;

test('control: a ChangeQuorum that does not lower the quorum carries no such warning', async () => {
  // Quorum stays 2; #1 at one signature does not become executable.
  useChain({
    quorum: 2,
    board: [ALICE, BOB, CAROL],
    pending: [
      { id: 1, action: send, signers: [CAROL] },
      { id: 2, action: { kind: 'ChangeQuorum', quorum: 2 }, signers: [CAROL] }
    ]
  });
  const card = await cardOf(2);
  expect(textOf(card)).not.toMatch(/#1/);
  expect((card.checks ?? []).some((check) => check.tone === 'bad')).toBe(false);
});

test('control: lowering the quorum with nothing else pending carries no warning', async () => {
  useChain({
    quorum: 2,
    board: [ALICE, BOB, CAROL],
    pending: [
      { id: 2, action: { kind: 'ChangeQuorum', quorum: 1 }, signers: [CAROL] }
    ]
  });
  const card = await cardOf(2);
  expect((card.checks ?? []).some((check) => check.tone === 'bad')).toBe(false);
});

test('lowering the quorum names the pending action it would arm, in red', async () => {
  useChain({
    quorum: 2,
    board: [ALICE, BOB, CAROL],
    pending: [
      { id: 1, action: send, signers: [CAROL] },
      { id: 2, action: { kind: 'ChangeQuorum', quorum: 1 }, signers: [CAROL] }
    ]
  });
  const card = await cardOf(2);
  // It names #1, the transfer that reaches its quorum the moment this lowers it.
  expect(textOf(card)).toMatch(/#1/);
  // ...and it is red, because #1 (1 signature) is executable once the quorum is 1.
  expect(
    (card.checks ?? []).some(
      (check) => check.tone === 'bad' && /#1/.test(check.text)
    )
  ).toBe(true);
});
