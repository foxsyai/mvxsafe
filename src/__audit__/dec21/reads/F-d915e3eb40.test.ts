/**
 * @jest-environment node
 *
 * F-d915e3eb40 (audit of 21 Dec 2026): the card opened with "Go to action"
 * drops the warning about unread actions when the full list cannot be read.
 *
 * readActionByNumber reads one action and checks it against every pending
 * action it knows of, to say which a lower quorum would make ready
 * (FIN-CON-01) or whose signatures a seat change revives (FND-01). When
 * getPendingActionFullInfo fails (a stored action of about 12 KB is enough,
 * SC-01), it fell back to the cards the page passed in and the page's
 * `olderUnread`, 0 by default, and 0 also when the page had read the list
 * whole but shows 20 cards. The card then said nothing about the actions it
 * could not see.
 *
 * Expected: with the full list unreadable, the action numbers that are
 * neither among the known cards nor known to be finished count as not read,
 * and the card says so.
 */
jest.mock('multisig/network', () => {
  const {
    networkMock,
    bigBytes,
    encodeAction
  } = require('../../display/fixtures');
  const scene: any = ((globalThis as any).__unread = {});
  const idOf = (args: Uint8Array[]) =>
    args[0]?.length ? parseInt(Buffer.from(args[0]).toString('hex'), 16) : 0;
  const parts = (fn: string, returnDataParts: Uint8Array[]) => ({
    function: fn,
    returnCode: 'ok',
    returnMessage: '',
    returnDataParts
  });
  return {
    ...networkMock,
    networkProvider: {
      ...networkMock.networkProvider,
      queryContract: async (query: {
        function: string;
        arguments?: Uint8Array[];
      }) => {
        const { function: fn, arguments: args = [] } = query;
        if (fn === 'getActionLastIndex')
          return parts(fn, [bigBytes(BigInt(scene.last))]);
        if (fn === 'getPendingActionFullInfo')
          throw new Error('storage decode error: invalid value');
        if (fn === 'getActionData') {
          const action = scene.actions(idOf(args));
          return parts(fn, [action ? encodeAction(action) : new Uint8Array(0)]);
        }
        if (fn === 'getActionSigners') return parts(fn, [new Uint8Array(0)]);
        return networkMock.networkProvider.queryContract(query);
      }
    }
  };
});

import { readActionByNumber } from 'multisig/reads';
import { ALICE, BOB, CAROL, SAFE, useChain } from '../../display/fixtures';

const scene = () => (globalThis as any).__unread;
const LAST = 30;

beforeEach(() => {
  useChain({ quorum: 3, board: [ALICE, BOB, CAROL], pending: [] });
  scene().last = LAST;
  // #30 lowers the quorum to 1; what the other numbers hold is not read.
  scene().actions = (id: number) =>
    id === LAST ? { kind: 'ChangeQuorum', quorum: 1 } : null;
});

const checksOf = async (options = {}) => {
  const found = await readActionByNumber(SAFE, LAST, options);
  if (found.status !== 'card') throw new Error(`no card: ${found.status}`);
  return (found.card.checks ?? []).map((check) => check.text).join(' ');
};

describe('F-d915e3eb40: a card read by number with the list unreadable', () => {
  it('says that the other action numbers were not read, with no list from the page', async () => {
    expect(await checksOf()).toMatch(
      /29 older action numbers have not been read/
    );
  });

  it('says so too when the page passes 0 unread', async () => {
    expect(await checksOf({ known: [], olderUnread: 0 })).toMatch(
      /have not been read/
    );
  });
});
