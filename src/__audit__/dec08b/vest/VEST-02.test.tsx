// VEST-02: on a stepped schedule built by hand, a step that lands while the
// card is on the screen is not read again, and Sign and Carry it out go to the
// wallet on a card that still says nothing vests at creation. The review of
// PR #47 had the page read a card again at every date on it, steps included
// (PTD-03); the re-review took the steps out again, so that a step of one
// second could not make the page read without end, and gave the reads a floor
// of a minute a card as well. With that floor the first change was no longer
// needed, and what it gave up is this (audit of 8 Dec 2026, past tranche
// dates).
//
// mvxvest (schedule.rs, vested_at): from the cliff on, a stepped schedule has
// released the steps done, floor((t - start) / interval) of them. This one
// starts two days before a midnight and steps every two days, so nothing has
// vested until that midnight and half of the total from it on. A board member
// who opens the safe ten minutes before, with the tab left open, and signs
// ten minutes after is shown a card that says nothing about vesting at
// creation: no "Claimable as soon as it is created", no amber line, and not
// even the time the card was read, which is only in the amber line. Half the
// total is claimable the moment the action is carried out. The card is red
// for the shape ("mvxsafe proposes only a schedule of tranches. Do not sign
// it."), and red does not hold Sign.
//
// nextVestingChange (multisig/vesting.js) now counts the cliff and the end of
// a stepped or linear schedule only, and the press guard in pages/Safe/Safe.tsx
// asks the same function, so nothing notices the step. A linear schedule has
// the same gap, a little every second; there the card at least says a share
// and the minute it was read.
//
// Expected: what PTD-03 set for every card: by the time the wallet is asked,
// the card on the screen says what vests at creation as of then, or the press
// is held.
//
// The fix it calls for: at the press, work out again what each vesting vests
// at creation and hold the press (and read the card again) when it is no
// longer what the card says, whatever the curve; it costs no read until
// someone presses. For a linear schedule, which moves every second, take a
// card read within the last minute as current, so the press cannot be held
// for ever. And say the time a card was read on every card that has a linear
// or stepped schedule, also when its share is still nothing.
jest.mock(
  'multisig/network',
  () => require('../../../multisig/tests/contractsMock').contractsNetworkMock
);
jest.mock('lib', () => require('../../display/mocks').libMock);
jest.mock('multisig/actions', () => ({
  ...require('../../display/mocks').actionsMock,
  // Kept: whether the card on the screen said what can be claimed at creation
  // at the moment the wallet was asked.
  signAction: jest.fn(() => {
    mockAsked.push(document.body.textContent?.includes(mockSaid) ?? false);
    return new Promise(() => undefined);
  }),
  performAction: jest.fn(() => {
    mockAsked.push(document.body.textContent?.includes(mockSaid) ?? false);
    return new Promise(() => undefined);
  }),
  proposeVestings: jest.fn(),
  proposeCancelVesting: jest.fn(),
  handOverSafe: jest.fn()
}));
// mvxvest and the safe as they answer when all is well; the action itself is
// decoded from the bytes the safe returns and its checks run as shipped.
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  readVestingFacts: jest.fn(async () => mockFacts),
  readVestingOfCancelKey: jest.fn(async () => null),
  readHeldCancelKeys: jest.fn(async () => [])
}));

import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { performAction, signAction } from 'multisig/actions';
import { topEncode } from 'multisig/legacyCalls';
import {
  encodeCreateBatchArgs,
  entryTotal,
  mvxvestFor,
  NewVesting,
  trancheSchedule,
  VestingFacts
} from 'multisig/vesting';
import { Safe } from 'pages/Safe/Safe';
import { ALICE, BOB, CAROL, SAFE, useChain } from '../../display/fixtures';
import { connectAs } from '../../display/mocks';

const V4 = '0e9ebff7c674c9fa4fb7c950a6edfb239a63ba688e88663b2f606ab45db04246';
const UNIT = 10n ** 18n;
const DAY = 86400;
const TOKEN = 'WEGLD-a28c59';
const pin = mvxvestFor('devnet')!;
// What the card says once it knows: half of the 10 can be claimed at once.
const mockSaid = `Claimable as soon as it is created: 5 ${TOKEN}`;
const mockAsked: boolean[] = [];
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

// The first step lands at midnight UTC, a month from now. The board member
// opens the safe ten minutes before it and presses ten minutes after it.
const STEP = (Math.floor(Date.now() / 1000 / DAY) + 30) * DAY;
const BEFORE = STEP - 600;
const AFTER = STEP + 600;
/** Built by hand: 10 in two steps of two days, the first at STEP. */
const stepped: NewVesting = {
  beneficiary: CAROL,
  total: 10n * UNIT,
  schedule: {
    start: STEP - 2 * DAY,
    cliff: STEP - 2 * DAY,
    cliffAmount: 0n,
    end: STEP + 2 * DAY,
    curve: { kind: 'stepped', interval: 2 * DAY }
  }
};
/** What the app proposes: 5 of 10 at the same midnight, 5 two days later. */
const tranches: NewVesting = {
  beneficiary: CAROL,
  schedule: trancheSchedule([
    { time: STEP, amount: 5n * UNIT },
    { time: STEP + 2 * DAY, amount: 5n * UNIT }
  ])
};

/** schedule.rs, validate and vested_at, for a stepped schedule mvxvest takes. */
const mvxvestReleases = (entry: NewVesting, t: number): bigint => {
  const { start, cliff, cliffAmount, end, curve } = entry.schedule;
  const total = entryTotal(entry);
  if (curve.kind !== 'stepped') throw new Error('a stepped schedule');
  // validate: the order, the cliff release, and an interval that fits.
  expect(total > 0n && start <= cliff && cliff <= end).toBe(true);
  expect(cliffAmount <= total).toBe(true);
  expect(curve.interval > 0 && curve.interval <= end - start).toBe(true);
  if (t < cliff) return 0n;
  if (t >= end) return total;
  const steps = BigInt(Math.ceil((end - start) / curve.interval));
  const done = BigInt(Math.floor((t - start) / curve.interval));
  return cliffAmount + ((total - cliffAmount) * done) / steps;
};

/** The batch as the safe stores it: its own token transfer, then createBatch. */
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

const SENTENCE = /Create 1 cancelable vesting of 10 WEGLD-a28c59 in all/;
const HELD =
  /What vests at creation has changed since this card was worked\s+out, so nothing was sent/;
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
/**
 * The safe's page, opened at `seconds` with the batch pending as action #7,
 * read from the bytes the contract returns, its checks run and its buttons live.
 */
const openAt = async (
  seconds: number,
  entry: NewVesting,
  signers: string[] = [ALICE]
) => {
  jest.setSystemTime(seconds * 1000);
  useChain({
    quorum: 2,
    board: [ALICE, BOB, CAROL],
    roles: { [BOB]: 2 },
    pending: [{ id: 7, action: vestingAction(entry), signers }]
  });
  render(
    <MemoryRouter initialEntries={[`/safe/${SAFE}`]}>
      <Routes>
        <Route path='/safe/:address' element={<Safe />} />
      </Routes>
    </MemoryRouter>
  );
  await screen.findAllByText(SENTENCE);
  // The cards' buttons wait a moment and a half after a list arrives.
  await settle(2000);
  await screen.findAllByText(/runs a release mvxsafe accepts/);
};

let quiet: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockAsked.length = 0;
  connectAs(BOB);
  window.localStorage.clear();
  window.sessionStorage.clear();
  (signAction as jest.Mock).mockClear();
  (performAction as jest.Mock).mockClear();
});
afterEach(() => {
  quiet.mockRestore();
  jest.useRealTimers();
});

describe('VEST-02: a step of a stepped schedule lands while the card is open', () => {
  it('control: mvxvest takes this schedule, releases nothing before the step and half from it on', () => {
    expect(mvxvestReleases(stepped, BEFORE)).toBe(0n);
    expect(mvxvestReleases(stepped, STEP - 1)).toBe(0n);
    expect(mvxvestReleases(stepped, STEP)).toBe(5n * UNIT);
    expect(mvxvestReleases(stepped, AFTER)).toBe(5n * UNIT);
  });

  it('control: opened before the step, the card rightly says nothing vests at creation, and is red for the shape', async () => {
    await openAt(BEFORE, stepped);
    expect(document.body.textContent).not.toContain(
      'Claimable as soon as it is created'
    );
    expect(document.body.textContent).not.toContain('Vests at creation');
    expect(document.body.textContent).toContain(
      'mvxsafe proposes only a schedule of tranches. Do not sign it.'
    );
  });

  it('control: opened after the step, the card says half can be claimed at creation', async () => {
    await openAt(AFTER, stepped);
    expect(document.body.textContent).toContain(
      `${mockSaid} (what its stepped schedule has released)`
    );
    expect(document.body.textContent).toContain('Vests at creation, as of');
  });

  it('control: a tranche dated at that midnight holds Sign until the card has been read again (PTD-03 holds)', async () => {
    await openAt(BEFORE, tranches);
    expect(document.body.textContent).not.toContain(mockSaid);
    // The clock passes the date while no timer runs: a laptop that slept.
    jest.setSystemTime(AFTER * 1000);
    fireEvent.click(button('Sign'));
    await settle(0);
    expect(signAction).not.toHaveBeenCalled();
    expect(screen.getByText(HELD)).toBeInTheDocument();
    await settle(1000);
    expect(document.body.textContent).toContain(mockSaid);
    fireEvent.click(button('Sign'));
    await settle(0);
    expect(mockAsked).toEqual([true]);
  });

  it('opened before the step and signed after it, the wallet is not asked on a card that says nothing vests at creation', async () => {
    await openAt(BEFORE, stepped);
    // Twenty minutes go by with the tab open: the step has landed.
    await settle((AFTER - BEFORE) * 1000);
    expect(Math.floor(Date.now() / 1000)).toBeGreaterThan(STEP);
    expect(mvxvestReleases(stepped, Math.floor(Date.now() / 1000))).toBe(
      5n * UNIT
    );

    fireEvent.click(button('Sign'));
    await settle(1000);
    // Either the card said it before the wallet was asked, or the wallet was
    // not asked.
    expect(mockAsked).not.toContain(false);
  });

  it('nor is it asked to carry it out', async () => {
    await openAt(BEFORE, stepped, [ALICE, CAROL]);
    // A laptop that slept through the step: no timer ran.
    jest.setSystemTime(AFTER * 1000);

    fireEvent.click(button('Carry it out'));
    await settle(1000);
    expect(mockAsked).not.toContain(false);
  });
});
