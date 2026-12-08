// A card that says what vests at creation says it as of the second it was
// read. When a tranche date on it passes while the page is open, the page
// reads it again by itself, at that second; and should that not have happened
// yet (a laptop asleep, a tab the browser slowed down), a press on Sign or
// Carry it out sends nothing and reads the card again first (PTD-03 of the
// review of PR #47, past tranche dates, 8 Dec 2026). One read of a card at a
// time, and by itself at most once a minute (re-review of PR #47).
jest.mock('multisig/network', () => {
  const base =
    require('../../../multisig/tests/contractsMock').contractsNetworkMock;
  return {
    ...base,
    // The network's clock, for a test that reads it.
    apiFresh: async (path: string) =>
      path.startsWith('/blocks')
        ? [{ timestamp: mockChain.stamp }]
        : base.api(path)
  };
});
jest.mock('lib', () => require('../../../__audit__/display/mocks').libMock);
jest.mock('multisig/actions', () => ({
  // Kept: whether the card on the screen marked the tranche when the wallet
  // was asked.
  signAction: jest.fn(() => {
    mockAsked.push(document.body.textContent?.includes(mockMark) ?? false);
    return new Promise(() => undefined);
  }),
  performAction: jest.fn(() => {
    mockAsked.push(document.body.textContent?.includes(mockMark) ?? false);
    return new Promise(() => undefined);
  }),
  unsignAction: jest.fn(),
  discardAction: jest.fn(),
  proposeSendEgld: jest.fn(),
  proposeSendToken: jest.fn(),
  proposeAddBoardMember: jest.fn(),
  proposeAddProposer: jest.fn(),
  proposeRemoveUser: jest.fn(),
  proposeChangeQuorum: jest.fn(),
  proposeVestings: jest.fn(),
  proposeCancelVesting: jest.fn(),
  handOverSafe: jest.fn()
}));
// Counted: every time a card's checks are run.
jest.mock('multisig/inspect', () => {
  const actual = jest.requireActual('multisig/inspect');
  return {
    ...actual,
    inspectAction: jest.fn((...args: unknown[]) =>
      actual.inspectAction(...args)
    )
  };
});
jest.mock('components/Address', () => ({
  AddressLine: ({ address }: { address: string }) => <span>{address}</span>
}));
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  readVestingFacts: jest.fn(() => mockFactsRead.next()),
  readVestingOfCancelKey: jest.fn(async () => null),
  readHeldCancelKeys: jest.fn(async () => [])
}));
jest.mock('multisig/reads', () => ({
  ...jest.requireActual('multisig/reads'),
  readOverview: jest.fn(),
  readPendingActions: jest.fn(),
  readHistory: jest.fn(),
  readUserRole: jest.fn(),
  readContractInfo: jest.fn(),
  readActionByNumber: jest.fn()
}));

import '../../../__audit__/display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { performAction, signAction } from 'multisig/actions';
import { readNetworkClock, resetNetworkClock } from 'multisig/clock';
import { inspectAction } from 'multisig/inspect';
import { topEncode } from 'multisig/legacyCalls';
import {
  readContractInfo,
  readHistory,
  readOverview,
  readPendingActions,
  readUserRole
} from 'multisig/reads';
import {
  encodeCreateBatchArgs,
  mvxvestFor,
  NewVesting,
  trancheSchedule,
  VestingFacts
} from 'multisig/vesting';
import { Safe } from 'pages/Safe/Safe';
import { ALICE, BOB, CAROL, SAFE } from '../../../__audit__/display/fixtures';
import { connectAs } from '../../../__audit__/display/mocks';

const V4 = '0e9ebff7c674c9fa4fb7c950a6edfb239a63ba688e88663b2f606ab45db04246';
const UNIT = 10n ** 18n;
const DAY = 86400;
const TOKEN = 'WEGLD-a28c59';
const pin = mvxvestFor('devnet')!;
const mockMark = '(vests at creation)';
const mockAsked: boolean[] = [];
const mockChain = { stamp: 0 };
// How mvxvest answers: at once, unless a test makes it take its time.
const mockFactsRead: { next: () => Promise<VestingFacts> } = {
  next: async () => mockFacts
};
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

// The first tranche falls at midnight UTC, a month from now.
const MIDNIGHT = (Math.floor(Date.now() / 1000 / DAY) + 30) * DAY;
const BEFORE = MIDNIGHT - 600;
const AFTER = MIDNIGHT + 600;
const entries: NewVesting[] = [
  {
    beneficiary: CAROL,
    schedule: trancheSchedule([
      { time: MIDNIGHT, amount: 4n * UNIT },
      { time: MIDNIGHT + 182 * DAY, amount: 6n * UNIT }
    ])
  }
];
const SENTENCE = 'Create 1 cancelable vesting on mvxvest';
const cardOf = (signers: string[], actionId = 7, batch = entries) => ({
  actionId,
  name: 'SendAsyncCall',
  description: SENTENCE,
  checksDue: true,
  data: {
    name: 'SendAsyncCall',
    fields: [
      {
        to: pin.address,
        egld_amount: 0n,
        endpoint_name: Buffer.from('ESDTTransfer'),
        arguments: [
          Buffer.from(TOKEN),
          Buffer.from(topEncode(10n * UNIT)),
          Buffer.from('createBatch'),
          ...encodeCreateBatchArgs({
            cancelable: true,
            label: 'Grants',
            entries: batch
          }).map((arg) => Buffer.from(arg))
        ]
      }
    ]
  },
  signerCount: signers.length,
  signers,
  formerSigners: [],
  quorumReached: signers.length >= 2
});
const overview = {
  address: SAFE,
  egld: 1,
  egldRaw: UNIT.toString(),
  egldPrice: 4,
  worthUsd: 4,
  tokens: [],
  nftCount: 0,
  quorum: 2,
  boardMembers: [ALICE, BOB, CAROL],
  proposers: [],
  proposerCount: 0,
  actionCount: 7,
  pendingCount: 1
};

const settle = async (ms: number) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};
const button = (name: string) => {
  let box: HTMLElement | null = screen.getAllByText(SENTENCE)[0];
  while (box && !box.querySelector('button')) box = box.parentElement;
  return [...box!.querySelectorAll('button')].find(
    (candidate) => candidate.textContent === name
  ) as HTMLButtonElement;
};
const openAt = async (seconds: number) => {
  jest.setSystemTime(seconds * 1000);
  render(
    <MemoryRouter initialEntries={[`/safe/${SAFE}`]}>
      <Routes>
        <Route path='/safe/:address' element={<Safe />} />
      </Routes>
    </MemoryRouter>
  );
  await screen.findAllByText(SENTENCE);
  await settle(2000);
  await screen.findAllByText(/runs a release mvxsafe accepts/);
};
const marks = () => screen.queryAllByText(mockMark).length;
const HELD =
  /What vests at creation has changed since this card was worked\s+out, so nothing was sent/;

let quiet: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockAsked.length = 0;
  connectAs(BOB);
  window.localStorage.clear();
  window.sessionStorage.clear();
  (signAction as jest.Mock).mockClear();
  (inspectAction as jest.Mock).mockClear();
  mockFactsRead.next = async () => mockFacts;
  resetNetworkClock();
  mockChain.stamp = 0;
  (performAction as jest.Mock).mockClear();
  (readOverview as jest.Mock).mockReset().mockResolvedValue(overview);
  (readPendingActions as jest.Mock)
    .mockReset()
    .mockResolvedValue([cardOf([ALICE])]);
  (readHistory as jest.Mock).mockReset().mockResolvedValue([]);
  (readUserRole as jest.Mock).mockReset().mockResolvedValue('BoardMember');
  (readContractInfo as jest.Mock).mockReset().mockResolvedValue({
    ownerAddress: SAFE,
    codeHash: '9WWFKcUczCmF6LKXc3TJCUF+0H77krHer4ABN/XCWGE=',
    exists: true
  });
});
afterEach(() => {
  quiet.mockRestore();
  jest.useRealTimers();
});

describe('a card on the screen while a tranche date passes', () => {
  it('is read again by itself at that second: the tranche is marked with nothing pressed', async () => {
    await openAt(BEFORE);
    expect(marks()).toBe(0);
    // Ten minutes less two seconds: not yet.
    await settle((MIDNIGHT - BEFORE - 2) * 1000);
    expect(marks()).toBe(0);
    await settle(4000);
    expect(marks()).toBe(1);
    expect(document.body.textContent).toContain(
      `Claimable as soon as it is created: 4 ${TOKEN} (1 tranche)`
    );
    expect(document.body.textContent).toContain('Vests at creation, as of');
    expect(document.body.textContent).not.toMatch(HELD);
    expect(signAction).not.toHaveBeenCalled();
  });

  it('pressed before that read, Sign sends nothing, reads the card again and says why', async () => {
    await openAt(BEFORE);
    // The clock passes the date while no timer runs: a laptop that slept.
    jest.setSystemTime(AFTER * 1000);
    fireEvent.click(button('Sign'));
    await settle(0);
    expect(signAction).not.toHaveBeenCalled();
    expect(screen.getByText(HELD)).toBeInTheDocument();
    expect(await screen.findAllByText(mockMark)).toHaveLength(1);

    // Pressed again on the card read now: the wallet is asked, once.
    fireEvent.click(button('Sign'));
    await settle(0);
    expect(signAction).toHaveBeenCalledTimes(1);
    expect(mockAsked).toEqual([true]);
    expect(screen.queryByText(HELD)).not.toBeInTheDocument();
  });

  it('Carry it out is held the same way', async () => {
    (readPendingActions as jest.Mock)
      .mockReset()
      .mockResolvedValue([cardOf([ALICE, CAROL])]);
    await openAt(BEFORE);
    expect(button('Carry it out')).toBeEnabled();
    jest.setSystemTime(AFTER * 1000);
    fireEvent.click(button('Carry it out'));
    await settle(0);
    expect(performAction).not.toHaveBeenCalled();
    expect(screen.getByText(HELD)).toBeInTheDocument();
    expect(await screen.findAllByText(mockMark)).toHaveLength(1);

    fireEvent.click(button('Carry it out'));
    await settle(0);
    expect(performAction).toHaveBeenCalledTimes(1);
    expect(mockAsked).toEqual([true]);
  });

  // Review of PR #48: a card worked out again at a date is worked out by the
  // page, outside any card's boundary. A throw there leaves that card
  // unchecked, with Sign held and Check again offered, not the page blank.
  it('a card whose working-out throws at its date is left unchecked, the page up', async () => {
    const actual = jest.requireActual('multisig/inspect');
    (inspectAction as jest.Mock).mockImplementationOnce(
      async (...args: unknown[]) => ({
        ...(await actual.inspectAction(...args)),
        at: () => {
          throw new Error('cannot work it out');
        }
      })
    );
    await openAt(BEFORE);
    expect(button('Sign')).toBeEnabled();
    await settle((MIDNIGHT + 2 - BEFORE) * 1000);
    expect(screen.getAllByText(SENTENCE).length).toBeGreaterThan(0);
    expect(
      screen.getByText(/The checks of this action could not be run/)
    ).toBeInTheDocument();
    expect(button('Sign')).toBeDisabled();
    expect(screen.getByText('Check again')).toBeInTheDocument();
  });

  // Fifth review of PR #50: a form's read finds the clocks more than a day
  // apart while no card is worked out again.
  it('a press after a read found the clocks a day apart sends nothing and says why', async () => {
    mockChain.stamp = BEFORE;
    mockFactsRead.next = async () => {
      await readNetworkClock();
      return mockFacts;
    };
    await openAt(BEFORE);
    expect(button('Sign')).toBeEnabled();
    await settle(61000);
    mockChain.stamp = BEFORE + 61 + 2 * DAY;
    await act(async () => {
      await readNetworkClock();
    });
    fireEvent.click(button('Sign'));
    await settle(0);
    expect(signAction).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        /Nothing was sent: worked out at that moment, this card could not be/
      )
    ).toBeInTheDocument();
    expect(document.body.textContent).toMatch(/differ by more than a day/);
    expect(button('Sign')).toBeDisabled();
  });

  it('a card with no date to come sets no timer and holds no press', async () => {
    await openAt(MIDNIGHT + 183 * DAY);
    // Every tranche has passed: nothing on it changes any more.
    expect(marks()).toBe(2);
    jest.setSystemTime((MIDNIGHT + 400 * DAY) * 1000);
    fireEvent.click(button('Sign'));
    await settle(0);
    expect(signAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(HELD)).not.toBeInTheDocument();
  });
});

// A date that passes changes only the clock: the card is worked out again
// from the batch it holds, and nothing is read (VEST-03, audit of 8 Dec 2026).
describe('a passing date reads nothing', () => {
  /**
   * Time going by a second at a time, React rendering in between as in a
   * browser: one long act() would hold every render, and with them the
   * timers the page sets again after each read, until it ends.
   */
  const live = async (ms: number) => {
    for (let gone = 0; gone < ms; gone += 1000)
      await settle(Math.min(1000, ms - gone));
  };
  /** How many times the checks of this card have been run. */
  const readsOf = (card: { data: unknown }) =>
    (inspectAction as jest.Mock).mock.calls.filter(
      ([data]) => data === card.data
    ).length;

  it('three cards that share a date are each marked at it, and none is read again', async () => {
    const cards = [7, 8, 9].map((id) => cardOf([ALICE], id));
    (readPendingActions as jest.Mock).mockReset().mockResolvedValue(cards);
    // Reads take their time, each its own, as on the network: one card's
    // answer comes while the others are still being read.
    let asked = 0;
    mockFactsRead.next = () =>
      new Promise((resolve) =>
        setTimeout(() => resolve(mockFacts), 1500 * ((asked++ % 3) + 1))
      );
    await openAt(BEFORE);
    await live(5000);
    expect(cards.map(readsOf)).toEqual([1, 1, 1]);
    await live((MIDNIGHT + 10 - BEFORE) * 1000);
    expect(screen.getAllByText(mockMark)).toHaveLength(3);
    expect(cards.map(readsOf)).toEqual([1, 1, 1]);
    // Nothing more until the next date, half a year off.
    await live(10 * 60 * 1000);
    expect(cards.map(readsOf)).toEqual([1, 1, 1]);
  });

  it('a stepped curve of one second, built by hand, is not read again and again', async () => {
    const card = cardOf([ALICE], 7, [
      {
        beneficiary: CAROL,
        total: 10n * UNIT,
        schedule: {
          start: BEFORE - 100,
          cliff: BEFORE - 100,
          cliffAmount: 0n,
          end: MIDNIGHT + 10 * DAY,
          curve: { kind: 'stepped', interval: 1 }
        }
      }
    ]);
    (readPendingActions as jest.Mock).mockReset().mockResolvedValue([card]);
    await openAt(BEFORE);
    expect(readsOf(card)).toBe(1);
    // Every second a step: the card says its share as of its read instead.
    await live(10 * 60 * 1000);
    expect(readsOf(card)).toBe(1);
    expect(document.body.textContent).toContain('Vests at creation, as of');
  });

  /** The timers the page sets with no wait at all while `ms` go by. */
  const zeroWaits = async (ms: number) => {
    const spy = jest.spyOn(window, 'setTimeout');
    try {
      await live(ms);
      return spy.mock.calls.filter(([, wait]) => !wait).length;
    } finally {
      spy.mockRestore();
    }
  };

  // Re-review of PR #47 (medium): a card carried out or discarded kept its
  // answer, and at its next date the page found nothing to read and set its
  // timer again at once, without end.
  it('a card that left the page before its date is not waited on', async () => {
    await openAt(BEFORE);
    // Carried out elsewhere: the next read of the safe no longer lists it.
    (readPendingActions as jest.Mock).mockReset().mockResolvedValue([]);
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('mvxsafe:settled', { detail: { addresses: [SAFE] } })
      );
    });
    await live(3000);
    expect(screen.queryByText(SENTENCE)).toBeNull();
    await live((MIDNIGHT - 30 - BEFORE) * 1000);
    expect(await zeroWaits(60 * 1000)).toBeLessThan(5);
  });

  // A network that stops answering cannot hold the card back at a date, nor
  // start a loop of timers: there is no read to wait for.
  it('a network that stops answering changes nothing at a date', async () => {
    const card = cardOf([ALICE]);
    (readPendingActions as jest.Mock).mockReset().mockResolvedValue([card]);
    await openAt(BEFORE);
    expect(readsOf(card)).toBe(1);
    // From here on mvxvest does not answer.
    mockFactsRead.next = () => new Promise(() => undefined);
    await live((MIDNIGHT + 5 - BEFORE) * 1000);
    expect(marks()).toBe(1);
    expect(readsOf(card)).toBe(1);
    expect(await zeroWaits(3 * 60 * 1000)).toBeLessThan(5);
    expect(readsOf(card)).toBe(1);
    // And the press goes through on the card worked out at the date.
    fireEvent.click(button('Sign'));
    await settle(0);
    expect(signAction).toHaveBeenCalledTimes(1);
  });
});
