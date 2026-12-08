// A computer whose clock is behind and that sleeps with the page open
// (review of PR #48): the network's second is carried on from its latest
// block by a steady clock that, on several systems, stands still during the
// sleep. On waking the card was judged on the second it fell asleep at, and a
// tranche that had passed meanwhile was not caught. Now a press is held and
// the network's clock read again first; showing the page again does the same.
jest.mock('multisig/network', () => {
  const base =
    require('../../../multisig/tests/contractsMock').contractsNetworkMock;
  const { SAFE: safe } = require('../../../__audit__/display/fixtures');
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
  // The network's own clock: the latest block, and the status of a shard.
  const block = () => ({
    hash: 'ab'.repeat(32),
    nonce: 1000,
    round: 1000,
    epoch: 10,
    shard: 1,
    timestamp: mockChain.now,
    timestampMs: mockChain.now * 1000
  });
  const status = () => ({
    erd_block_timestamp: mockChain.now,
    erd_block_timestamp_ms: mockChain.now * 1000,
    erd_current_round: 1000,
    erd_epoch_number: 10,
    erd_highest_final_nonce: 999,
    erd_nonce: 1000
  });
  const statusAnswer = () => ({
    data: { status: status() },
    error: '',
    code: 'successful'
  });
  const api = async (path: string) => {
    if (/^\/blocks\/latest/.test(path)) return block();
    if (/^\/blocks(\?|$)/.test(path)) return [block()];
    if (/^\/network\/status/.test(path)) return statusAnswer();
    // What the safe holds of the token it vests.
    if (path.startsWith(`/accounts/${safe}/tokens/WEGLD-a28c59`))
      return {
        identifier: 'WEGLD-a28c59',
        balance: '1000000000000000000000',
        decimals: 18
      };
    return base.api(path);
  };
  return {
    ...base,
    api,
    apiFresh: api,
    gatewayFresh: async (path: string) => {
      if (/^\/network\/status/.test(path)) return statusAnswer();
      throw new Error(`this gateway has no answer for ${path}`);
    },
    networkProvider: {
      ...base.networkProvider,
      queryContract: async (query: { function: string }) =>
        views[query.function]
          ? {
              function: query.function,
              returnCode: 'ok',
              returnMessage: '',
              returnDataParts: views[query.function]
            }
          : base.networkProvider.queryContract(query),
      getNetworkStatus: async () => ({
        raw: status(),
        blockTimestamp: mockChain.now,
        blockTimestampMs: mockChain.now * 1000,
        blockNonce: 1000n,
        highestFinalNonce: 999n,
        currentRound: 1000n,
        currentEpoch: 10
      }),
      getLatestBlock: async () => ({ raw: block(), ...block() }),
      getBlock: async () => ({ raw: block(), ...block() })
    }
  };
});
jest.mock('lib', () => require('../../../__audit__/display/mocks').libMock);
jest.mock('multisig/actions', () => ({
  ...require('../../../__audit__/display/mocks').actionsMock,
  signAction: jest.fn(() => new Promise(() => undefined)),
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

import '../../../__audit__/display/restoreSetImmediate';
import '@testing-library/jest-dom';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen
} from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { signAction } from 'multisig/actions';
import { resetNetworkClock } from 'multisig/clock';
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
import {
  ALICE,
  BOB,
  CAROL,
  SAFE,
  useChain
} from '../../../__audit__/display/fixtures';
import { connectAs } from '../../../__audit__/display/mocks';

const mockV4 =
  '0e9ebff7c674c9fa4fb7c950a6edfb239a63ba688e88663b2f606ab45db04246';
const pin = mvxvestFor('devnet')!;
const mockPinned = pin.address;
/** The time of the network's latest block, in seconds. */
const mockChain = { now: 0 };
const UNIT = 10n ** 18n;
const DAY = 86400;
const HOUR = 3600;
const TOKEN = 'WEGLD-a28c59';

// What the app proposes: 4 of 10 at a midnight a month from now, 6 half a year
// later.
const DATE = (Math.floor(Date.now() / 1000 / DAY) + 30) * DAY;
const entry: NewVesting = {
  beneficiary: CAROL,
  schedule: trancheSchedule([
    { time: DATE, amount: 4n * UNIT },
    { time: DATE + 182 * DAY, amount: 6n * UNIT }
  ])
};
const vestingAction = {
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
};

const SENTENCE = /Create 1 cancelable vesting of 10 WEGLD-a28c59 in all/;
const MARK = '(vests at creation)';
const AMOUNT = `Claimable as soon as it is created: 4 ${TOKEN} (1 tranche)`;
const settle = async (ms: number) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};
const signButton = () => {
  let box: HTMLElement | null = screen.getAllByText(SENTENCE)[0];
  while (box && !box.querySelector('button')) box = box.parentElement;
  return [...box!.querySelectorAll('button')].find(
    (candidate) => candidate.textContent === 'Sign'
  ) as HTMLButtonElement | undefined;
};
/**
 * The safe's page with the batch pending as action #7, opened on a computer
 * whose clock says `computer` while the network's latest block says `network`.
 */
const open = async ({
  computer,
  network
}: {
  computer: number;
  network: number;
}) => {
  jest.setSystemTime(computer * 1000);
  mockChain.now = network;
  useChain({
    quorum: 2,
    board: [ALICE, BOB, CAROL],
    roles: { [BOB]: 2 },
    pending: [{ id: 7, action: vestingAction, signers: [ALICE] }]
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
  for (let round = 0; round < 5; round++) await settle(1000);
  return document.body.textContent ?? '';
};

let quiet: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  connectAs(BOB);
  resetNetworkClock();
  (signAction as jest.Mock).mockClear();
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

const CLOCK_MOVED = /This computer's clock moved since this card was worked/;

/** Two hours of sleep: this computer's clock moves on, the steady one does not. */
const sleep = (hours: number) => {
  jest.setSystemTime(Date.now() + hours * HOUR * 1000);
  mockChain.now += hours * HOUR;
};

describe('a computer that sleeps with the page open', () => {
  // Three hours behind, an hour and a half before the date on the network.
  const opened = { computer: DATE - 4.5 * HOUR, network: DATE - 1.5 * HOUR };

  it('control: awake, the card is judged on the network clock and Sign goes', async () => {
    const text = await open(opened);
    expect(text).toMatch(/This computer's clock is 3 hours behind/);
    expect(text).not.toContain(MARK);
    fireEvent.click(signButton()!);
    await settle(0);
    expect(signAction).toHaveBeenCalledTimes(1);
  });

  it('a press after the sleep reads the network clock again, works the card out on it and sends nothing', async () => {
    await open(opened);
    sleep(2);
    fireEvent.click(signButton()!);
    await settle(1000);
    expect(signAction).not.toHaveBeenCalled();
    expect(screen.getByText(CLOCK_MOVED)).toBeInTheDocument();
    expect(document.body.textContent).toContain(MARK);
    expect(document.body.textContent).toContain(AMOUNT);
    // Pressed again on the card worked out now: the wallet is asked.
    fireEvent.click(signButton()!);
    await settle(0);
    expect(signAction).toHaveBeenCalledTimes(1);
  });

  it('showing the page again after the sleep works the card out with nothing pressed', async () => {
    await open(opened);
    sleep(2);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await settle(1000);
    expect(document.body.textContent).toContain(MARK);
    expect(document.body.textContent).toContain(AMOUNT);
    expect(screen.queryByText(CLOCK_MOVED)).toBeNull();
  });
});
