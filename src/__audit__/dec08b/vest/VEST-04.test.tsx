// VEST-04: what vests at creation is worked out on the computer's own clock,
// and nothing compares that clock with the network's. mvxvest decides by the
// time of the block that creates the vesting. On a computer whose clock is
// behind (a wrong time zone, a machine that booted another system, a clock
// that was never set), a tranche that has already passed on the network is
// shown as one still to come: no "(vests at creation)", no "Claimable as soon
// as it is created", no amber line, and Sign is live. The amber line is also
// the only place that says what time the card was read at, so a card that
// finds nothing in the past gives the signer no way to notice (audit of
// 8 Dec 2026, past tranche dates).
//
// The same clock decides whether the form asks its proposer for the tick
// (VestingForm.tsx, vestingProblem's `now`), whether the page reads a card
// again (the timer in pages/Safe/Safe.tsx) and whether a press is held
// (passedSinceRead): inspectVesting's `now`, Date.now() everywhere.
//
// Nobody but the signer sets that clock, so this is a signer told less than
// the transaction does by their own machine, not by an attacker: low. It is
// the one input of the feature that is never checked against the chain.
//
// Expected: when the network's own clock says a tranche date has passed, the
// card says the tranche vests at creation, with its amount. Or the card says
// that the computer's clock and the network's disagree, in red, and holds
// Sign and Carry it out until they agree.
//
// The fix it calls for: read the network's time with the card's other facts
// (the latest block's timestamp) and use the later of the two clocks for what
// vests at creation, in the form as well; or refuse to say it, in red, while
// the two differ by more than a minute. And say the time a card was read on
// every vesting card, also when nothing vests at creation.
//
// This test gives the network's clock wherever the public API, the gateway
// and the SDK give it: /blocks and /blocks/latest on the API, /network/status
// on the gateway, and the provider's getNetworkStatus, getLatestBlock and
// getBlock. A fix that reads it somewhere else has to add that place to the
// mock below.
jest.mock('multisig/network', () => {
  const base =
    require('../../../multisig/tests/contractsMock').contractsNetworkMock;
  const { SAFE: safe } = require('../../display/fixtures');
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
jest.mock('lib', () => require('../../display/mocks').libMock);
jest.mock('multisig/actions', () => ({
  ...require('../../display/mocks').actionsMock,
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
// How a card that will not trust the computer's time could say so.
const CLOCK = /clock|computer's time|network's time/i;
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

describe('VEST-04: a computer whose clock is behind the network', () => {
  it('control: both clocks before the date, the card rightly says nothing vests at creation, and Sign is live', async () => {
    const text = await open({
      computer: DATE - 2 * HOUR,
      network: DATE - 2 * HOUR
    });
    expect(text).toContain('runs a release mvxsafe accepts');
    expect(text).toContain('it pays exactly the vestings');
    expect(text).not.toContain(MARK);
    expect(text).not.toContain('Claimable as soon as it is created');
    // Nothing on the page speaks of a clock while the two agree.
    expect(text).not.toMatch(CLOCK);
    expect(signButton()).toBeEnabled();
  });

  it('control: both clocks after the date, the card marks the tranche and says its amount', async () => {
    const text = await open({ computer: DATE + HOUR, network: DATE + HOUR });
    expect(text).toContain(MARK);
    expect(text).toContain(AMOUNT);
  });

  it('the computer three hours behind, the date passed on the network: the card says it vests at creation, or holds Sign and names the clock', async () => {
    const text = await open({
      computer: DATE - 2 * HOUR,
      network: DATE + HOUR
    });
    // The card was read: this is not a card whose checks could not be run.
    expect(text).toContain('runs a release mvxsafe accepts');
    const signHeld = signButton()?.disabled !== false;
    const told =
      text.includes(MARK) && text.includes(AMOUNT)
        ? 'says what vests at creation'
        : CLOCK.test(text) && signHeld
          ? 'names the clock and holds Sign'
          : `says nothing of it, Sign ${signHeld ? 'held' : 'live'}`;
    expect(told).toMatch(
      /^(says what vests at creation|names the clock and holds Sign)$/
    );
  });
});
