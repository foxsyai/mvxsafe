// A card that says what vests at creation says it as of the second it was
// read. When a tranche date on it passes while the page is open, the page
// reads it again by itself, at that second; and should that not have happened
// yet (a laptop asleep, a tab the browser slowed down), a press on Sign or
// Carry it out sends nothing and reads the card again first (PTD-03 of the
// review of PR #47, past tranche dates, 8 Dec 2026).
jest.mock(
  'multisig/network',
  () => require('../../../multisig/tests/contractsMock').contractsNetworkMock
);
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
jest.mock('components/Address', () => ({
  AddressLine: ({ address }: { address: string }) => <span>{address}</span>
}));
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  readVestingFacts: jest.fn(async () => mockFacts),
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
const cardOf = (signers: string[]) => ({
  actionId: 7,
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
            entries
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
  await screen.findByText(SENTENCE);
  await settle(2000);
  await screen.findByText(/runs a release mvxsafe accepts/);
};
const marks = () => screen.queryAllByText(mockMark).length;
const HELD =
  /A tranche date has passed since this card was read, so nothing was sent/;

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
