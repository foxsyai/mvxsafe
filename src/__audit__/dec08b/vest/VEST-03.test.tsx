// VEST-03: a date that passes costs five contract queries a card, every time,
// though nothing on chain has changed. The page reads a card again when a
// date on it passes, "by itself at most once a minute", and its comment says
// nothing is forgotten from the cache, since only the clock has changed. But
// the card's checks ask mvxvest for its pause, its two key collections and
// its two fees through a cache key that is new at every call
// (multisig/vestingReads.ts, `view`), so none of the five is ever answered
// from the cache, and twenty cards read in the same second ask the same five
// questions twenty times (audit of 8 Dec 2026, past tranche dates).
//
// The floor is a minute a card, not a minute a page. Anyone who may propose
// can put twenty batches on a safe, built by hand with tranches a minute
// apart (mvxvest takes 120 tranches a vesting, and a batch holds several
// vestings): every open tab of that safe then sends mvxvest 100 queries a
// minute, for hours. That is close to the two requests a second the public
// API allows one visitor, and over 40% of what the page's own queue lets
// through (four a second), so every other read on the page waits its turn
// behind them. The re-review of PR #47 called one card read every two seconds
// a medium finding: thirty reads a minute. This is twenty reads a minute, the
// twenty cards a page shows, with the floor in place.
//
// What vests at creation is a sum over the action's own bytes and the time:
// it needs no read at all.
//
// Expected: dates passing on the cards of a page do not multiply the reads of
// the chain by the number of cards. The cards still say, by themselves, what
// vests at creation.
//
// The fix it calls for: when only the clock has changed, work the card's
// "vests at creation" out again from the batch it already holds (the list
// does so already from `details.now`; the amber line is built from the same
// figures), without running the checks again. Or, at the least, let the cards
// read in the same minute share one answer for mvxvest's five views.
jest.mock('multisig/network', () => {
  const base =
    require('../../../multisig/tests/contractsMock').contractsNetworkMock;
  const text = (value: string) => Uint8Array.from(Buffer.from(value));
  // mvxvest's views as the pinned devnet contract answers them: not paused,
  // its two key collections, no fee.
  const views: Record<string, Uint8Array[]> = {
    isCreationPaused: [new Uint8Array(0)],
    getClaimKeyCollection: [text('VESTKEY-8f217c')],
    getCancelKeyCollection: [text('VESTCANCEL-bd731d')],
    getFee: [new Uint8Array(0)],
    getTokenFee: [new Uint8Array(0)]
  };
  return {
    ...base,
    networkProvider: {
      ...base.networkProvider,
      queryContract: async (query: { function: string }) => {
        if (!views[query.function])
          return base.networkProvider.queryContract(query);
        // Counted: every question the page puts to mvxvest.
        mockAsked.push(query.function);
        return {
          function: query.function,
          returnCode: 'ok',
          returnMessage: '',
          returnDataParts: views[query.function]
        };
      }
    }
  };
});
jest.mock('lib', () => require('../../display/mocks').libMock);
jest.mock('multisig/actions', () => ({
  ...require('../../display/mocks').actionsMock,
  proposeVestings: jest.fn(),
  proposeCancelVesting: jest.fn(),
  handOverSafe: jest.fn()
}));
// The code mvxvest runs is the accepted release; everything else about an
// account is read as shipped.
jest.mock('multisig/accountFacts', () => {
  const actual = jest.requireActual('multisig/accountFacts');
  return {
    ...actual,
    readAccountFacts: jest.fn(async (address: string) => ({
      ...(await actual.readAccountFacts(address)),
      ...(address === mockPinned ? { codeHash: mockV4, codeUnread: false } : {})
    }))
  };
});
// The vesting facts are read as shipped; only the safe's cancel keys are not.
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  readVestingOfCancelKey: jest.fn(async () => null),
  readHeldCancelKeys: jest.fn(async () => [])
}));

import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { topEncode } from 'multisig/legacyCalls';
import { mockAccounts } from 'multisig/tests/contractsMock';
import {
  encodeCreateBatchArgs,
  entryTotal,
  mvxvestFor,
  NewVesting,
  trancheSchedule
} from 'multisig/vesting';
import { Safe } from 'pages/Safe/Safe';
import { ALICE, BOB, CAROL, SAFE, useChain } from '../../display/fixtures';
import { connectAs } from '../../display/mocks';

const mockV4 =
  '0e9ebff7c674c9fa4fb7c950a6edfb239a63ba688e88663b2f606ab45db04246';
const pin = mvxvestFor('devnet')!;
const mockPinned = pin.address;
const mockAsked: string[] = [];
const UNIT = 10n ** 18n;
const DAY = 86400;
const TOKEN = 'WEGLD-a28c59';
const VIEWS = 5;
const MINUTES = 5;

// Five tranches a minute apart from a midnight a month from now, then one a
// year later. The page is opened ten minutes before the first.
const FIRST = (Math.floor(Date.now() / 1000 / DAY) + 30) * DAY;
const BEFORE = FIRST - 600;
/** Built by hand, one batch a card: each card its own amounts, so its own bytes. */
const batch = (card: number): NewVesting => ({
  beneficiary: CAROL,
  schedule: trancheSchedule([
    ...Array.from({ length: MINUTES }, (_unused, minute) => ({
      time: FIRST + minute * 60,
      amount: BigInt(card) * UNIT
    })),
    { time: FIRST + 365 * DAY, amount: BigInt(card) * UNIT }
  ])
});
const vestingAction = (entry: NewVesting) => ({
  kind: 'SendAsyncCall' as const,
  to: pin.address,
  endpoint: 'ESDTTransfer',
  args: [
    TOKEN,
    topEncode(entryTotal(entry)),
    'createBatch',
    ...encodeCreateBatchArgs({
      cancelable: true,
      label: 'Grants',
      entries: [entry]
    })
  ]
});

const settle = async (ms: number) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};
/** Time going by a second at a time, the page drawing in between as in a browser. */
const live = async (ms: number) => {
  for (let gone = 0; gone < ms; gone += 1000)
    await settle(Math.min(1000, ms - gone));
};
const marks = () => screen.queryAllByText('(vests at creation)').length;

/**
 * The safe's page with `cards` batches pending, opened ten minutes before
 * their first date and left open until a minute after their fifth. Returns
 * what mvxvest was asked on the first read, while nothing passed, and while
 * the five dates passed, and the tranches the page marks at the end.
 */
const watch = async (cards: number) => {
  mockAsked.length = 0;
  jest.setSystemTime(BEFORE * 1000);
  useChain({
    quorum: 2,
    board: [ALICE, BOB, CAROL],
    roles: { [BOB]: 2 },
    pending: Array.from({ length: cards }, (_unused, at) => ({
      id: at + 1,
      action: vestingAction(batch(at + 1)),
      signers: [ALICE]
    }))
  });
  render(
    <MemoryRouter initialEntries={[`/safe/${SAFE}`]}>
      <Routes>
        <Route path='/safe/:address' element={<Safe />} />
      </Routes>
    </MemoryRouter>
  );
  await live(20 * 1000);
  expect(screen.getAllByText(/Create 1 cancelable vesting/)).toHaveLength(
    cards
  );
  expect(screen.getAllByText(/runs a release mvxsafe accepts/)).toHaveLength(
    cards
  );
  const firstRead = mockAsked.length;
  // Up to five seconds before the first date.
  await live((FIRST - 5 - BEFORE - 20) * 1000);
  const whileNothingPassed = mockAsked.length - firstRead;
  expect(marks()).toBe(0);
  // The five dates pass, a minute apart.
  await live((MINUTES * 60 + 5) * 1000);
  const whileDatesPassed = mockAsked.length - firstRead - whileNothingPassed;
  return { firstRead, whileNothingPassed, whileDatesPassed, marks: marks() };
};

let quiet: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  connectAs(BOB);
  window.localStorage.clear();
  window.sessionStorage.clear();
  // The safe as one made with mvxsafe is: its own owner, payable by contracts.
  mockAccounts[SAFE] = {
    balance: UNIT.toString(),
    ownerAddress: SAFE,
    codeHash: '9WWFKcUczCmF6LKXc3TJCUF+0H77krHer4ABN/XCWGE=',
    isPayableBySmartContract: true
  };
});
afterEach(() => {
  cleanup();
  delete mockAccounts[SAFE];
  quiet.mockRestore();
  jest.useRealTimers();
});

describe('VEST-03: what the dates passing on a page of cards ask of the chain', () => {
  it('control: one card asks mvxvest its five views once when it is read, and nothing while no date passes', async () => {
    const one = await watch(1);
    expect(one.firstRead).toBe(VIEWS);
    expect(one.whileNothingPassed).toBe(0);
    // Its five dates, each marked by itself: at most one read a minute.
    expect(one.marks).toBe(MINUTES);
    expect(one.whileDatesPassed).toBeLessThanOrEqual(VIEWS * MINUTES);
  });

  it('twenty cards whose dates pass together ask it no more than twice what one card does', async () => {
    const twenty = await watch(20);
    // Read once each when the page opens, as before: that is not the finding.
    expect(twenty.firstRead).toBe(20 * VIEWS);
    expect(twenty.whileNothingPassed).toBe(0);
    // Every card says its five tranches vest at creation, with nothing pressed.
    expect(twenty.marks).toBe(20 * MINUTES);
    // And the chain was not asked the same five questions for every card
    // every minute: 50 here, where it is asked 500 times.
    expect(twenty.whileDatesPassed).toBeLessThanOrEqual(2 * VIEWS * MINUTES);
  });
});
