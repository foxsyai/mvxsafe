// F-551b86abaa (audit of 21 Dec 2026): eight failed performAction
// transactions sent by a stranger hide a delivered payment in the History.
//
// readHistory looks up what a failed carry-out did (FIN-TXB-08) for the first
// eight failed performAction transactions among the last 25, the newest
// first, whoever sent them. Anyone can send the safe performAction: it fails
// at once for a sender with no role, costs a little gas, and is listed like a
// real one. Eight of those after a real carry-out that paid and then failed
// use up the eight lookups, and the real one is shown as plain "failed": a
// board can propose and sign the payment again.
//
// Expected: the carry-outs sent by the board and the proposers are looked up
// first, and one that was not looked up says so.
jest.mock('multisig/network', () => ({
  ...jest.requireActual('multisig/network'),
  api: jest.fn()
}));

import { Address } from '@multiversx/sdk-core';
import { api } from 'multisig/network';
import { readHistory } from 'multisig/reads';

const SAFE = Address.newFromHex(
  `00000000000000000500${'22'.repeat(22)}`
).toBech32();
const MEMBER = new Address(new Uint8Array(32).fill(0x11)).toBech32();
const STRANGER = new Address(new Uint8Array(32).fill(0x44)).toBech32();
const text = (value: string) => Buffer.from(value).toString('base64');
const hash = (at: number) => at.toString(16).padStart(64, '0');
const REAL = hash(0xaa);

const listed = (txHash: string, sender: string) => ({
  txHash,
  timestamp: 1764892800,
  sender,
  function: 'performAction',
  status: 'fail'
});

// The real carry-out paid, then a later step failed.
const delivered = {
  txHash: REAL,
  status: 'fail',
  logs: {
    events: [
      {
        identifier: 'performAction',
        address: SAFE,
        topics: [text('startPerformAction')]
      },
      {
        identifier: 'callBack',
        address: SAFE,
        topics: [text('asyncCallSuccess')]
      }
    ]
  }
};

beforeEach(() => {
  (api as jest.Mock).mockReset().mockImplementation(async (path: string) => {
    if (path.startsWith(`/accounts/${SAFE}/transactions`)) {
      // Ten strangers' failures, the newest, then the board's own.
      return [
        ...Array.from({ length: 10 }, (_, at) => listed(hash(at), STRANGER)),
        listed(REAL, MEMBER)
      ];
    }
    if (path === `/transactions/${REAL}`) return delivered;
    // A stranger's performAction fails before it does anything.
    const asked = path.split('/')[2];
    return {
      txHash: asked,
      status: 'fail',
      logs: {
        events: [{ identifier: 'signalError', address: STRANGER, topics: [] }]
      }
    };
  });
});

const roles = { boardMembers: [MEMBER], proposers: [] as string[] };

describe('F-551b86abaa: strangers cannot use up the lookups of the History', () => {
  it('control: with ten failures before it, the board member is looked up only when the roles are known', async () => {
    const entries = await readHistory(SAFE);
    expect(entries.find((entry) => entry.txHash === REAL)?.failedAs).toBe(
      undefined
    );
  });

  it("the board's own failed carry-out is looked up first, and says it paid", async () => {
    const entries = await readHistory(SAFE, Promise.resolve(roles));
    expect(entries.find((entry) => entry.txHash === REAL)?.failedAs).toBe(
      'delivered'
    );
  });

  it('a failed carry-out that was not looked up says so', async () => {
    const entries = await readHistory(SAFE);
    const skipped = entries.filter((entry) => entry.notLookedUp);
    expect(skipped.map((entry) => entry.txHash)).toEqual([
      hash(8),
      hash(9),
      REAL
    ]);
  });
});
