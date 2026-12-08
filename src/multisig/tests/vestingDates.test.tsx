// Dates on a vesting card (audit of 8 Dec 2026): a second past any calendar
// is written as a number rather than thrown on (VEST-01); a card worked out
// again at another second, from the batch it holds, says what a fresh read at
// that second says (VEST-03); a press is held whenever what vests at creation
// has changed since the card was worked out, whatever the curve (VEST-02); and
// a computer whose clock is behind is named on the card (VEST-04).
jest.mock('multisig/network', () => {
  const base = require('./contractsMock').contractsNetworkMock;
  return {
    ...base,
    apiFresh: async (path: string) => {
      if (path.startsWith('/blocks')) return [{ timestamp: mockChain.stamp }];
      return base.api(path);
    }
  };
});
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  readVestingFacts: jest.fn(async () => {
    await jest.requireActual('multisig/clock').readNetworkClock();
    return mockFacts;
  }),
  readVestingOfCancelKey: jest.fn(async () => null)
}));
import '../../__audit__/display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { cleanup, render, screen } from '@testing-library/react';
import { VestingDetails } from 'components/Pending/VestingDetails';
import { resetNetworkClock } from 'multisig/clock';
import { inspectAction } from 'multisig/inspect';
import { topEncode } from 'multisig/legacyCalls';
import {
  encodeCreateBatchArgs,
  mvxvestFor,
  NewVesting,
  trancheSchedule,
  utcMinute,
  VestingFacts
} from 'multisig/vesting';
import { VestingDetails as Details, outOfDate } from 'multisig/vestingCard';
import { ALICE, BOB, SAFE } from '../../__audit__/display/fixtures';

const V4 = '0e9ebff7c674c9fa4fb7c950a6edfb239a63ba688e88663b2f606ab45db04246';
const UNIT = 10n ** 18n;
const DAY = 86400;
const TOKEN = 'FOXSY-5d5f3e';
const pin = mvxvestFor('devnet')!;
const FIRST = (Math.floor(Date.now() / 1000 / DAY) + 30) * DAY;
const mockChain = { stamp: 0 };
const mockFacts: VestingFacts = {
  codeHash: V4,
  creationPaused: false,
  claimKeyIssued: true,
  cancelKeyIssued: true,
  claimKeyCollection: pin.claimKey,
  cancelKeyCollection: pin.cancelKey,
  fee: 0n,
  tokenFeeBps: 0,
  safePayableBySc: true,
  safeBalance: 1000n * UNIT,
  safeEgld: UNIT
};

/** A batch as anyone may propose it, built by hand, to the pinned mvxvest. */
const handBuilt = (hand: NewVesting[], total: bigint) => ({
  name: 'SendAsyncCall',
  fields: [
    {
      to: pin.address,
      egld_amount: 0n,
      endpoint_name: Buffer.from('ESDTTransfer'),
      arguments: [
        Buffer.from(TOKEN),
        Buffer.from(topEncode(total)),
        Buffer.from('createBatch'),
        ...encodeCreateBatchArgs({
          cancelable: true,
          label: 'by hand',
          entries: hand
        }).map((arg) => Buffer.from(arg))
      ]
    }
  ]
});

type Entry = NewVesting & { total: bigint };
const tranches: Entry = {
  beneficiary: ALICE,
  total: 10n * UNIT,
  schedule: trancheSchedule([
    { time: FIRST, amount: 4n * UNIT },
    { time: FIRST + 182 * DAY, amount: 6n * UNIT }
  ])
};
// Tranches dated before a later cliff wait for it.
const heldByCliff: Entry = {
  beneficiary: BOB,
  total: 6n * UNIT,
  schedule: {
    start: FIRST - 10 * DAY,
    cliff: FIRST + 5 * DAY,
    cliffAmount: 0n,
    end: FIRST + 20 * DAY,
    curve: {
      kind: 'tranches',
      tranches: [
        { time: FIRST - 10 * DAY, amount: 2n * UNIT },
        { time: FIRST, amount: 2n * UNIT },
        { time: FIRST + 20 * DAY, amount: 2n * UNIT }
      ]
    }
  }
};
const curve = (kind: 'linear' | 'stepped'): Entry => ({
  beneficiary: BOB,
  total: 40n * UNIT,
  schedule: {
    start: FIRST,
    cliff: FIRST,
    cliffAmount: 0n,
    end: FIRST + 40 * DAY,
    curve: kind === 'linear' ? { kind } : { kind, interval: 7 * DAY }
  }
});

const at = (seconds: number) =>
  jest.spyOn(Date, 'now').mockReturnValue(seconds * 1000);
const texts = (checks: { text: string }[]) => checks.map((check) => check.text);

beforeEach(() => {
  resetNetworkClock();
  mockChain.stamp = 0;
});
afterEach(() => {
  jest.restoreAllMocks();
  cleanup();
});

describe('a second past any calendar date (VEST-01)', () => {
  it('is written as a number, and the last second a Date holds as a date', () => {
    expect(utcMinute(FIRST)).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d UTC$/);
    expect(utcMinute(8640000000000)).toBe('+275760-09-13 00:00 UTC');
    expect(utcMinute(8640000000001)).toBe(
      'second 8640000000001, past any calendar date'
    );
    expect(utcMinute(2n ** 64n - 1n)).toBe(
      'second 18446744073709551615, past any calendar date'
    );
  });

  it('a batch dated past it is drawn, its date as a number', () => {
    const far = 2n ** 63n;
    const details: Details = {
      kind: 'create',
      contract: pin.address,
      token: TOKEN,
      decimals: 18,
      cancelable: true,
      label: '',
      entries: [
        {
          beneficiary: ALICE,
          total: UNIT,
          schedule: {
            start: FIRST,
            cliff: FIRST,
            cliffAmount: 0n,
            end: Number(far),
            curve: {
              kind: 'tranches',
              tranches: [{ time: Number(far), amount: UNIT }]
            }
          }
        }
      ],
      paidToken: UNIT,
      paidEgld: 0n,
      now: FIRST
    };
    render(<VestingDetails details={details} />);
    expect(screen.getAllByText(/past any calendar date/).length).toBe(1);
  });
});

describe('a card worked out again at another second (VEST-03)', () => {
  const batches: [string, NewVesting[], bigint][] = [
    ['tranches', [tranches], 10n * UNIT],
    ['tranches held by a later cliff', [heldByCliff], 6n * UNIT],
    ['a stepped schedule', [curve('stepped')], 40n * UNIT],
    ['a linear schedule', [curve('linear')], 40n * UNIT],
    ['all of them in one batch', [tranches, heldByCliff], 16n * UNIT]
  ];
  const seconds = [
    FIRST - 10,
    FIRST,
    FIRST + 10,
    FIRST + 5 * DAY,
    FIRST + 8 * DAY,
    FIRST + 200 * DAY
  ];

  it.each(batches)(
    '%s: says what a fresh read at that second says, and reads nothing',
    async (_name, hand, total) => {
      const action = handBuilt(hand, total);
      at(FIRST - 20 * DAY);
      const first = await inspectAction(action, SAFE);
      expect(first.at).toBeDefined();
      const { readVestingFacts } = jest.requireMock('multisig/vestingReads');
      for (const second of seconds) {
        at(second);
        const fresh = await inspectAction(action, SAFE);
        const reads = readVestingFacts.mock.calls.length;
        const again = first.at!(second);
        expect(readVestingFacts.mock.calls.length).toBe(reads);
        expect(texts(again.checks)).toEqual(texts(fresh.checks));
        expect(again.checks.map((check) => check.tone)).toEqual(
          fresh.checks.map((check) => check.tone)
        );
        expect(again.vesting).toEqual(fresh.vesting);
        expect(again.perform).toEqual(fresh.perform);
        expect(again.hold).toEqual(fresh.hold);
        // And once more from the card worked out again.
        expect(texts(again.at!(second + 1).checks)).toEqual(
          texts(first.at!(second + 1).checks)
        );
      }
    }
  );
});

describe('a press on a card that no longer says what vests at creation (VEST-02)', () => {
  const card = (
    entry: Entry,
    now: number
  ): Extract<Details, { kind: 'create' }> => ({
    kind: 'create',
    contract: pin.address,
    token: TOKEN,
    decimals: 18,
    cancelable: true,
    label: '',
    entries: [entry],
    paidToken: entry.total,
    paidEgld: 0n,
    now
  });

  it('tranches: held once a tranche date has passed, not before', () => {
    expect(outOfDate(card(tranches, FIRST - 600), FIRST - 1)).toBe(false);
    expect(outOfDate(card(tranches, FIRST - 600), FIRST)).toBe(true);
    expect(outOfDate(card(tranches, FIRST), FIRST + 100 * DAY)).toBe(false);
  });

  it('a cliff that releases the tranches it held', () => {
    expect(outOfDate(card(heldByCliff, FIRST + DAY), FIRST + 5 * DAY - 1)).toBe(
      false
    );
    expect(outOfDate(card(heldByCliff, FIRST + DAY), FIRST + 5 * DAY)).toBe(
      true
    );
  });

  it('stepped: held at each step, whatever was said before it', () => {
    const stepped = curve('stepped');
    expect(outOfDate(card(stepped, FIRST - 600), FIRST + 7 * DAY - 1)).toBe(
      false
    );
    expect(outOfDate(card(stepped, FIRST - 600), FIRST + 7 * DAY)).toBe(true);
    expect(outOfDate(card(stepped, FIRST + DAY), FIRST + 7 * DAY)).toBe(true);
    expect(outOfDate(card(stepped, FIRST + 7 * DAY), FIRST + 13 * DAY)).toBe(
      false
    );
  });

  it('linear: its share stands for a minute, then the card is worked out again', () => {
    const linear = curve('linear');
    expect(outOfDate(card(linear, FIRST + DAY), FIRST + DAY + 60)).toBe(false);
    expect(outOfDate(card(linear, FIRST + DAY), FIRST + DAY + 61)).toBe(true);
    // Its start: nothing before it, so the first second counts at once.
    expect(outOfDate(card(linear, FIRST - 600), FIRST + 1)).toBe(true);
    // Its end: the whole total.
    expect(
      outOfDate(card(linear, FIRST + 40 * DAY - 30), FIRST + 40 * DAY)
    ).toBe(true);
  });

  it('nothing to say for a cancel card or a card with no time', () => {
    expect(outOfDate(undefined, FIRST)).toBe(false);
    expect(
      outOfDate({ ...card(tranches, FIRST), now: undefined }, FIRST + DAY)
    ).toBe(false);
    expect(
      outOfDate({ kind: 'cancel', contract: pin.address, keys: [] }, FIRST)
    ).toBe(false);
  });
});

describe("a computer whose clock is behind the network's (VEST-04)", () => {
  const CLOCK = /This computer's clock is .* behind the network's/;

  it('the card is judged on the network clock and says so', async () => {
    at(FIRST - 2 * 3600);
    mockChain.stamp = FIRST + 3600;
    const card = await inspectAction(handBuilt([tranches], 10n * UNIT), SAFE);
    const lines = texts(card.checks).join('\n');
    expect(lines).toMatch(/Vests at creation, as of/);
    expect(lines).toMatch(
      /This computer's clock is 3 hours behind the network's/
    );
    expect(card.vesting?.kind === 'create' && card.vesting.now).toBe(
      FIRST + 3600
    );
  });

  it('clocks more than a day apart: said in red, and Sign and Carry it out held', async () => {
    at(FIRST - 2 * DAY);
    mockChain.stamp = FIRST + 3600;
    const card = await inspectAction(handBuilt([tranches], 10n * UNIT), SAFE);
    expect(texts(card.checks).join('\n')).toMatch(
      /This computer's clock and the network's differ by more than a day/
    );
    // Either clock can be the wrong one (audit of 8 Dec 2026).
    expect(texts(card.checks).join('\n')).toMatch(
      /what vests at creation cannot be said here\. Check this computer's clock and set it if it is wrong, then load this page again\. If it is right, the time the MultiversX API gives is off: try again later\./
    );
    expect(card.hold).toBe(true);
    // Worked out again, it still holds.
    expect(card.at!(FIRST - 2 * DAY + 60).hold).toBe(true);
  });

  it('a network clock that could not be read is said in amber', async () => {
    at(FIRST - 2 * 3600);
    mockChain.stamp = 0;
    const card = await inspectAction(handBuilt([tranches], 10n * UNIT), SAFE);
    expect(texts(card.checks).join('\n')).toMatch(
      /The network's clock could not be read/
    );
    expect(
      card.checks.find((check) => /could not be read/.test(check.text))?.tone
    ).toBe('warn');
    expect(card.hold).toBeUndefined();
  });

  it('control: clocks that agree say nothing of a clock', async () => {
    at(FIRST - 2 * 3600);
    mockChain.stamp = FIRST - 2 * 3600 - 3;
    const card = await inspectAction(handBuilt([tranches], 10n * UNIT), SAFE);
    expect(texts(card.checks).join('\n')).not.toMatch(CLOCK);
    expect(card.vesting?.kind === 'create' && card.vesting.now).toBe(
      FIRST - 2 * 3600
    );
  });
});
