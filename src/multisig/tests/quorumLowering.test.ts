/**
 * @jest-environment node
 */
// Lowering the quorum (audit FIN-CON-01, 5 Dec 2026). The contract counts a
// pending action's signatures against the quorum of the moment, so a change to
// a lower number makes every pending action that already has that many
// signatures ready at once. The card of the change names them, in red.
jest.mock(
  'multisig/network',
  () => require('../../__audit__/display/fixtures').networkMock
);

import { Address } from '@multiversx/sdk-core';
import { PendingAction, quorumLines, readPendingActions } from 'multisig/reads';
import {
  ALICE,
  BOB,
  CAROL,
  SAFE,
  useChain
} from '../../__audit__/display/fixtures';

const PAYEE = new Address(new Uint8Array(32).fill(7)).toBech32();
// Once on the board, no longer: its signatures do not count.
const FORMER = new Address(new Uint8Array(32).fill(9)).toBech32();

const transfer = (id: number, signers: string[]) => ({
  id,
  action: { kind: 'SendTransferExecute' as const, to: PAYEE, egld: 1n },
  signers
});
const change = (id: number, quorum: number) => ({
  id,
  action: { kind: 'ChangeQuorum' as const, quorum },
  signers: [ALICE]
});

const cardOf = async (id: number) =>
  (await readPendingActions(SAFE)).find((action) => action.actionId === id)!;
const red = (card: PendingAction) =>
  (card.checks ?? []).filter((check) => check.tone === 'bad');

test('each action the lower quorum readies is named with its count; one ready today is not', async () => {
  useChain({
    quorum: 3,
    board: [ALICE, BOB, CAROL],
    pending: [
      transfer(1, [ALICE, BOB]),
      transfer(2, [BOB, CAROL]),
      transfer(3, [ALICE, BOB, CAROL]),
      transfer(4, [CAROL]),
      change(5, 2)
    ]
  });
  const [line, ...others] = red(await cardOf(5));
  expect(others).toHaveLength(0);
  expect(line.text).toBe(
    'Lowering the signatures needed from 3 to 2 makes pending actions ready that are not ready today: #1 has 2 signatures, #2 has 2 signatures. ' +
      'Once this is carried out, any board member or proposer can carry them out at once, with no new signature. Read each of them before signing this.'
  );
});

test('a signature of someone who left the board is not counted', async () => {
  useChain({
    quorum: 3,
    board: [ALICE, BOB, CAROL],
    pending: [transfer(1, [ALICE, FORMER]), change(2, 2)]
  });
  expect(red(await cardOf(2))).toHaveLength(0);
});

test('raising the quorum, or keeping it, names nothing', async () => {
  for (const next of [2, 3]) {
    useChain({
      quorum: 2,
      board: [ALICE, BOB, CAROL],
      pending: [transfer(1, [ALICE]), change(2, next)]
    });
    const card = await cardOf(2);
    expect((card.checks ?? []).some((check) => /#1/.test(check.text))).toBe(
      false
    );
  }
});

test('a quorum of 0 readies every pending action, and a long list is counted, not spelled out', async () => {
  useChain({
    quorum: 2,
    board: [ALICE, BOB, CAROL],
    pending: [
      ...Array.from({ length: 14 }, (_, at) => transfer(at + 1, [])),
      change(15, 0)
    ]
  });
  const [line] = red(await cardOf(15));
  expect(line.text).toMatch(
    /^Lowering the signatures needed from 2 to 0 makes pending actions ready/
  );
  expect(line.text).toMatch(
    /#1 has 0 signatures, .*#12 has 0 signatures, and 2 more\./
  );
  expect(line.text).not.toMatch(/#13/);
});

test('older action numbers not read are said, since their signatures cannot be counted', () => {
  const entry = {
    actionId: 30,
    name: 'ChangeQuorum',
    data: { name: 'ChangeQuorum', fields: [1] },
    signerCount: 1,
    signers: [ALICE],
    formerSigners: [],
    quorumReached: false,
    description: ''
  } as PendingAction;
  const lines = quorumLines(entry, { quorum: 2 }, [entry], 2900);
  expect(lines).toEqual([
    {
      tone: 'warn',
      aboutSeats: true,
      text: '2,900 older action numbers have not been read, so a signed action among them that this would make ready is not counted here. Load more before relying on this.'
    }
  ]);
  // Nothing older to read, nothing ready: nothing said.
  expect(quorumLines(entry, { quorum: 2 }, [entry], 0)).toEqual([]);
});
