/**
 * @jest-environment node
 *
 * X-0472b78b9b (audit of 21 Dec 2026): the ChangeQuorum and AddBoardMember
 * cards each work out their effect alone, so together they can make an action
 * executable with no red line on either.
 *
 * Quorum 3, board Alice, Bob, Carol. #1 pays out and holds Carol's signature
 * and Dave's, given before Dave left the board: one valid signature. #2 gives
 * Dave a seat again, #3 lowers the quorum to 2. The card of #3 compared #1's
 * one signature of today with 2, and named nothing; the card of #2 compared
 * two signatures with the quorum of today, 3, and was amber. Both carried out,
 * #1 has 2 of 2 and anyone with a role can carry it out at once. Two pending
 * AddBoardMember that each bring back a signature on the same action were
 * missed the same way.
 *
 * Expected: each card counts the other pending seat and quorum changes too,
 * and says in red, naming them, when together they make an action ready.
 */
jest.mock(
  'multisig/network',
  () => require('../../display/fixtures').networkMock
);

import { Address } from '@multiversx/sdk-core';
import { PendingAction, readPendingActions } from 'multisig/reads';
import { ALICE, BOB, CAROL, SAFE, useChain } from '../../display/fixtures';

const DAVE = new Address(new Uint8Array(32).fill(0x44)).toBech32();
const ERIN = new Address(new Uint8Array(32).fill(0x55)).toBech32();
const PAYEE = new Address(new Uint8Array(32).fill(7)).toBech32();
const payout = {
  kind: 'SendTransferExecute' as const,
  to: PAYEE,
  egld: 10n ** 18n
};

const red = (action: PendingAction | undefined) =>
  (action?.checks ?? [])
    .filter((check) => check.tone === 'bad')
    .map((check) => check.text)
    .join(' ');

const read = async () => {
  const list = await readPendingActions(SAFE);
  return (id: number) => list.find((action) => action.actionId === id);
};

describe('X-0472b78b9b: seat and quorum changes are counted together', () => {
  it('control: the seat alone leaves #1 short of the quorum, in amber', async () => {
    useChain({
      quorum: 3,
      board: [ALICE, BOB, CAROL],
      pending: [
        { id: 1, action: payout, signers: [CAROL, DAVE] },
        {
          id: 2,
          action: { kind: 'AddBoardMember', address: DAVE },
          signers: [CAROL]
        }
      ]
    });
    const card = await read();
    expect(red(card(2))).toBe('');
  });

  const together = () =>
    useChain({
      quorum: 3,
      board: [ALICE, BOB, CAROL],
      pending: [
        { id: 1, action: payout, signers: [CAROL, DAVE] },
        {
          id: 2,
          action: { kind: 'AddBoardMember', address: DAVE },
          signers: [CAROL]
        },
        {
          id: 3,
          action: { kind: 'ChangeQuorum', quorum: 2 },
          signers: [CAROL]
        }
      ]
    });

  it('the quorum card names #1 and the seat that brings it there, in red', async () => {
    together();
    const card = await read();
    const text = red(card(3));
    expect(text).toMatch(/#1/);
    expect(text).toMatch(/#2/);
  });

  it('the seat card names #1 and the quorum change that brings it there, in red', async () => {
    together();
    const card = await read();
    const text = red(card(2));
    expect(text).toMatch(/#1/);
    expect(text).toMatch(/#3/);
  });

  it('two seats that each bring back a signature on #1 are counted together', async () => {
    useChain({
      quorum: 3,
      board: [ALICE, BOB, CAROL],
      pending: [
        { id: 1, action: payout, signers: [CAROL, DAVE, ERIN] },
        {
          id: 2,
          action: { kind: 'AddBoardMember', address: DAVE },
          signers: [CAROL]
        },
        {
          id: 3,
          action: { kind: 'AddBoardMember', address: ERIN },
          signers: [CAROL]
        }
      ]
    });
    const card = await read();
    expect(red(card(2))).toMatch(/#1/);
    expect(red(card(2))).toMatch(/#3/);
    expect(red(card(3))).toMatch(/#2/);
  });
});
