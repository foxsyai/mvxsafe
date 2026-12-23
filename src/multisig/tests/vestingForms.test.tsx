// The two vesting forms (6 Nov 2026): what is refused before anything reaches
// a wallet, what the signers will see, and exactly what is proposed. The
// mvxvest reads are replaced here; vestingReads.ts reads them on devnet.
jest.mock(
  'multisig/network',
  () => require('./contractsMock').contractsNetworkMock
);
jest.mock('multisig/actions', () => ({
  proposeVestings: jest.fn(async () => 'session'),
  proposeCancelVesting: jest.fn(async () => 'session')
}));
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  readVestingFacts: jest.fn(
    async () => mockFacts.answers.shift() ?? mockFacts.current
  ),
  readHeldCancelKeys: jest.fn(async () => mockKeys.current)
}));

import '../../__audit__/display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { CancelVestingForm } from 'components/Propose/CancelVestingForm';
import { ProposePanel } from 'components/Propose/ProposePanel';
import { VestingForm } from 'components/Propose/VestingForm';
import { proposeCancelVesting, proposeVestings } from 'multisig/actions';
import { readNetworkClock, resetNetworkClock } from 'multisig/clock';
import {
  batchBudget,
  mvxvestFor,
  pastKeyOf,
  trancheSchedule,
  VESTING_LIMITS,
  VestingFacts
} from 'multisig/vesting';
import { readHeldCancelKeys } from 'multisig/vestingReads';
import type { HeldCancelKey, VestingState } from 'multisig/vestingReads';
import { ALICE, BOB, SAFE } from '../../__audit__/display/fixtures';

const V5 = '4271ff128e5657a4d4065d3add7aebe9386b5cfd95aa44248bca85bcc4bc6a70';
const UNIT = 10n ** 18n;
const pin = mvxvestFor('devnet')!;
const TOKEN = 'FOXSY-5d5f3e';
const tokens = [
  {
    identifier: TOKEN,
    ticker: 'FOXSY',
    name: 'Foxsy',
    balance: (1000n * UNIT).toString(),
    decimals: 18,
    amount: 1000
  }
];
const signer = { address: ALICE, nonce: 1 };
const factsWith = (over: Partial<VestingFacts> = {}): VestingFacts => ({
  codeHash: V5,
  creationPaused: false,
  claimKeyIssued: true,
  cancelKeyIssued: true,
  fee: 0n,
  tokenFeeBps: 0,
  safePayableBySc: true,
  safeBalance: 1000n * UNIT,
  safeEgld: UNIT,
  ...over
});
const mockFacts: { current: VestingFacts; answers: VestingFacts[] } = {
  current: factsWith(),
  answers: []
};
const mockKeys: { current: HeldCancelKey[] } = { current: [] };
const year = new Date().getUTCFullYear() + 1;

beforeEach(() => {
  jest.clearAllMocks();
  mockFacts.current = factsWith();
  mockFacts.answers = [];
  mockKeys.current = [];
});

const renderVesting = async () => {
  render(
    <VestingForm
      safe={SAFE}
      signer={signer}
      tokens={tokens}
      onProposed={() => undefined}
    />
  );
  await act(async () => undefined);
};
const rows = (text: string) =>
  fireEvent.change(
    screen.getByLabelText(/Tranches, one a line/, { selector: 'textarea' }),
    { target: { value: text } }
  );
const propose = () => screen.getByRole('button', { name: 'Propose' });

describe('Create vestings', () => {
  // Review of PR #47: the tip said 49 vestings without cancel keys, where the
  // form takes at most 48 (the batch limit since the audit of 6 Nov 2026).
  it('its tip gives the limits the form keeps', async () => {
    await renderVesting();
    for (const tip of screen.getAllByRole('button', { name: 'What is this?' }))
      fireEvent.click(tip);
    expect(
      screen.getByText(/cancelable vestings per proposal/).textContent
    ).toContain(
      `At most ${VESTING_LIMITS.batchCancelable} cancelable vestings per proposal, ${VESTING_LIMITS.batch} otherwise.`
    );
    expect(VESTING_LIMITS.batch).toBe(48);
  });

  it('shows the signers every vesting, then proposes exactly the rows', async () => {
    await renderVesting();
    rows(
      [
        `${ALICE}, ${year}-05-01, 4`,
        `${BOB}, ${year}-05-01, 6`,
        `${ALICE}, ${year}-11-01, 6`
      ].join('\n')
    );
    fireEvent.change(screen.getByLabelText(/^Label/, { selector: 'input' }), {
      target: { value: 'Grants' }
    });
    expect(screen.getByText('2 vestings, 3 tranches')).toBeInTheDocument();
    expect(screen.getByText(/fees read zero now/)).toBeInTheDocument();
    expect(screen.getByText(ALICE)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(propose());
    });
    expect(proposeVestings).toHaveBeenCalledTimes(1);
    const [, safe, input] = (proposeVestings as jest.Mock).mock.calls[0];
    expect(safe).toBe(SAFE);
    expect(input).toMatchObject({
      pin,
      token: TOKEN,
      cancelable: true,
      label: 'Grants',
      decimals: 18
    });
    expect(input.entries).toEqual([
      {
        beneficiary: ALICE,
        schedule: trancheSchedule([
          { time: Date.UTC(year, 4, 1) / 1000, amount: 4n * UNIT },
          { time: Date.UTC(year, 10, 1) / 1000, amount: 6n * UNIT }
        ])
      },
      {
        beneficiary: BOB,
        schedule: trancheSchedule([
          { time: Date.UTC(year, 4, 1) / 1000, amount: 6n * UNIT }
        ])
      }
    ]);
  });

  // This test once refused any date in the past ("is in the past"). Since the
  // brief of 8 Dec 2026 (past tranche dates) a recent past date is a choice
  // the proposer can tick (the tests below), so a date years back is now
  // refused by the typing-mistake guard instead, ticked or not.
  it('refuses a date more than 400 days back before anything reaches the wallet, even ticked', async () => {
    await renderVesting();
    rows(`${ALICE}, 2020-05-01, 4`);
    expect(
      screen.getByText(
        /more than 400 days in the past, which looks like a typing mistake/
      )
    ).toBeInTheDocument();
    expect(propose()).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/Some tranches are in the past/));
    expect(
      screen.getByLabelText(/Some tranches are in the past/)
    ).toBeChecked();
    expect(
      screen.getByText(/more than 400 days in the past/)
    ).toBeInTheDocument();
    expect(propose()).toBeDisabled();
  });

  it("names mvxvest's fees, and how to create without them", async () => {
    mockFacts.current = factsWith({ fee: 10n ** 17n, tokenFeeBps: 10 });
    await renderVesting();
    rows(`${ALICE}, ${year}-05-01, 1000`);
    expect(
      screen.getByText(/charges 0\.1 EGLD a vesting and 0\.1% of each/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/1 FOXSY-5d5f3e and 0\.1 EGLD for this batch/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/set both to zero first \(setFee 0 and setTokenFee 0\)/)
    ).toBeInTheDocument();
  });

  it("shows the carry-out budget the card will give, the data charge included (PR #30's review)", async () => {
    for (const facts of [
      factsWith(),
      factsWith({ fee: 10n ** 17n, tokenFeeBps: 10 })
    ]) {
      jest.clearAllMocks();
      mockFacts.current = facts;
      const { unmount } = render(
        <VestingForm
          safe={SAFE}
          signer={signer}
          tokens={tokens}
          onProposed={() => undefined}
        />
      );
      await act(async () => undefined);
      rows(
        [ALICE, BOB]
          .flatMap((who, at) => [
            `${who}, ${year}-0${at + 2}-01, 10`,
            `${who}, ${year}-0${at + 5}-01, 20`,
            `${who}, ${year}-1${at}-01, 30`
          ])
          .join('\n')
      );
      const shown = screen.getByText(/Carrying it out is given/).textContent;
      await act(async () => {
        fireEvent.click(propose());
      });
      const [, , input] = (proposeVestings as jest.Mock).mock.calls[0];
      const budget = batchBudget({ ...input, safe: SAFE, facts });
      expect(shown).toContain(
        `given ${(Number(budget) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 1 })}M gas`
      );
      unmount();
    }
  });

  it('proposes nothing when the fees changed between showing them and pressing Propose', async () => {
    await renderVesting();
    rows(`${ALICE}, ${year}-05-01, 4`);
    mockFacts.answers = [factsWith({ fee: 10n ** 17n })];
    await act(async () => {
      fireEvent.click(propose());
    });
    expect(proposeVestings).not.toHaveBeenCalled();
    expect(screen.getByText(/fees changed just now/)).toBeInTheDocument();
  });

  it("writes one person's half-yearly schedule into the rows", async () => {
    await renderVesting();
    fireEvent.change(screen.getByLabelText('Beneficiary'), {
      target: { value: ALICE }
    });
    fireEvent.change(screen.getByLabelText('Total'), {
      target: { value: '800' }
    });
    fireEvent.change(screen.getByLabelText('First tranche'), {
      target: { value: `${year}-01-15` }
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Add these tranches to the rows' })
    );
    const text = (
      screen.getByLabelText(/Tranches, one a line/, {
        selector: 'textarea'
      }) as HTMLTextAreaElement
    ).value.split('\n');
    expect(text).toHaveLength(8);
    expect(text[0]).toBe(`${ALICE}, ${year}-01-15, 100`);
    expect(text[7]).toBe(`${ALICE}, ${year + 3}-07-15, 100`);
  });

  it('refuses a safe that cannot receive the keys', async () => {
    mockFacts.current = factsWith({ safePayableBySc: false });
    await renderVesting();
    rows(`${ALICE}, ${year}-05-01, 4`);
    expect(
      screen.getByText(/not payable by smart contracts/)
    ).toBeInTheDocument();
    expect(propose()).toBeDisabled();
  });
});

describe('Cancel a vesting', () => {
  const state: VestingState = {
    id: 7,
    creator: SAFE,
    beneficiary: BOB,
    token: TOKEN,
    total: 10n * UNIT,
    schedule: trancheSchedule([
      { time: Date.UTC(year, 4, 1) / 1000, amount: 10n * UNIT }
    ]),
    cancelable: true,
    createdAt: 1,
    claimNonce: 9,
    cancelNonce: 5,
    label: 'Grants',
    claimed: 0n,
    cancelledAt: 0,
    vested: 0n,
    claimable: 0n,
    finalAmount: 0n,
    refunded: 0n,
    timestamp: 2
  };

  it('lists the keys with what a cancel now would do, and proposes the one chosen', async () => {
    mockKeys.current = [
      { identifier: `${pin.cancelKey}-05`, nonce: 5, vesting: state },
      {
        identifier: `${pin.cancelKey}-06`,
        nonce: 6,
        vesting: { ...state, id: 8, cancelledAt: 3 }
      }
    ];
    render(
      <CancelVestingForm
        safe={SAFE}
        signer={signer}
        onProposed={() => undefined}
      />
    );
    await act(async () => undefined);
    expect(
      screen.getByText(
        /0 FOXSY-5d5f3e stays theirs to claim and 10 FOXSY-5d5f3e comes back to this safe/
      )
    ).toBeInTheDocument();
    expect(screen.getByText(/Already cancelled/)).toBeInTheDocument();
    const [first, second] = screen.getAllByRole('radio');
    expect(second).toBeDisabled();
    fireEvent.click(first);
    await act(async () => {
      fireEvent.click(propose());
    });
    expect(proposeCancelVesting).toHaveBeenCalledWith(
      signer,
      SAFE,
      expect.objectContaining({ pin, collection: pin.cancelKey, nonce: 5 })
    );
  });

  // The keys show as they are read, before the decimals of their tokens: the
  // form gave 10 FOXSY as 10000000000000000000 base units until those came,
  // about a second on devnet (24 Dec 2026).
  describe("while the token's decimals are still being read", () => {
    const network = jest.requireMock('multisig/network');
    const held: HeldCancelKey[] = [
      { identifier: `${pin.cancelKey}-05`, nonce: 5, vesting: state }
    ];
    const open = async (token: Promise<unknown>) => {
      const { api } = network;
      jest
        .spyOn(network, 'api')
        .mockImplementation((path) =>
          path === `/tokens/${TOKEN}` ? token : api(path)
        );
      (readHeldCancelKeys as jest.Mock).mockImplementationOnce(
        async (_pin, _safe, { onProgress }) => {
          onProgress(held);
          return held;
        }
      );
      render(
        <CancelVestingForm
          safe={SAFE}
          signer={signer}
          onProposed={() => undefined}
        />
      );
      await act(async () => undefined);
      fireEvent.click(screen.getByRole('radio'));
    };
    afterEach(() => jest.restoreAllMocks());

    it('says so, gives no amount and holds Propose; then gives them in the token', async () => {
      let answer: (token: unknown) => void = () => undefined;
      await open(new Promise((resolve) => (answer = resolve)));
      expect(screen.getByText(/reading its amounts/)).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/base units/);
      expect(document.body.textContent).not.toMatch(/comes back to this safe/);
      expect(propose()).toBeDisabled();
      await act(async () => answer({ decimals: 18, type: 'FungibleESDT' }));
      expect(document.body.textContent).not.toMatch(/reading its amounts/);
      expect(
        screen.getByText(
          /0 FOXSY-5d5f3e stays theirs to claim and 10 FOXSY-5d5f3e comes back to this safe/
        )
      ).toBeInTheDocument();
      expect(propose()).toBeEnabled();
    });

    it('control: decimals that cannot be read give base units and the cancel can still be proposed', async () => {
      await open(Promise.reject(new Error('not read')));
      expect(
        screen.getByText(
          /10000000000000000000 base units of FOXSY-5d5f3e comes back to this safe/
        )
      ).toBeInTheDocument();
      expect(propose()).toBeEnabled();
    });
  });

  it('says when a key is for a vesting someone else created (FIN-CAL-02)', async () => {
    mockKeys.current = [
      { identifier: `${pin.cancelKey}-05`, nonce: 5, vesting: state },
      {
        identifier: `${pin.cancelKey}-06`,
        nonce: 6,
        vesting: { ...state, id: 8, creator: ALICE }
      }
    ];
    render(
      <CancelVestingForm
        safe={SAFE}
        signer={signer}
        onProposed={() => undefined}
      />
    );
    await act(async () => undefined);
    const notes = screen.getAllByText(/not this safe/);
    expect(notes).toHaveLength(1);
    expect(notes[0].textContent).toBe(
      `Created by ${ALICE}, not this safe: make sure it is the one you mean. `
    );
  });

  it('says when the safe holds no key', async () => {
    render(
      <CancelVestingForm
        safe={SAFE}
        signer={signer}
        onProposed={() => undefined}
      />
    );
    await act(async () => undefined);
    expect(
      screen.getByText(/holds no cancel key of mvxvest/)
    ).toBeInTheDocument();
  });
});

describe('the propose panel', () => {
  it('offers both on a network with mvxvest pinned', async () => {
    render(
      <ProposePanel
        safe={SAFE}
        signer={signer}
        tokens={tokens}
        boardSize={3}
        onProposed={() => undefined}
      />
    );
    expect(
      screen.getByRole('button', { name: 'Create vestings' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Cancel a vesting' })
    ).toBeInTheDocument();
  });
});

describe('the holdings', () => {
  it('list each cancel key the safe holds with the vesting it stops', async () => {
    const { HeldCancelKeys } =
      await import('components/Pending/HeldCancelKeys');
    mockKeys.current = [
      {
        identifier: `${pin.cancelKey}-05`,
        nonce: 5,
        vesting: {
          id: 7,
          creator: SAFE,
          beneficiary: BOB,
          token: TOKEN,
          total: 10n * UNIT,
          schedule: trancheSchedule([
            { time: Date.UTC(year, 4, 1) / 1000, amount: 10n * UNIT }
          ]),
          cancelable: true,
          createdAt: 1,
          claimNonce: 9,
          cancelNonce: 5,
          label: 'Grants',
          claimed: 0n,
          cancelledAt: 0,
          vested: 0n,
          claimable: 0n,
          finalAmount: 0n,
          refunded: 0n,
          timestamp: 2
        }
      }
    ];
    render(
      <ul>
        <HeldCancelKeys safe={SAFE} nftCount={3} />
      </ul>
    );
    await act(async () => undefined);
    expect(screen.getByText(/mvxvest cancel keys: 1/)).toBeInTheDocument();
    expect(screen.getByText(`${pin.cancelKey}-05`)).toBeInTheDocument();
    expect(screen.getByText(/vesting #7, "Grants", to/)).toBeInTheDocument();
    expect(screen.queryByText(/not this safe/)).toBeNull();
  });

  it('say who created a vesting when it was not this safe (FIN-CAL-02)', async () => {
    const { HeldCancelKeys } =
      await import('components/Pending/HeldCancelKeys');
    mockKeys.current = [
      {
        identifier: `${pin.cancelKey}-06`,
        nonce: 6,
        vesting: {
          id: 8,
          creator: ALICE,
          beneficiary: BOB,
          token: TOKEN,
          total: 10n * UNIT,
          schedule: trancheSchedule([
            { time: Date.UTC(year, 4, 1) / 1000, amount: 10n * UNIT }
          ]),
          cancelable: true,
          createdAt: 1,
          claimNonce: 11,
          cancelNonce: 6,
          label: 'Grants',
          claimed: 0n,
          cancelledAt: 0,
          vested: 0n,
          claimable: 0n,
          finalAmount: 0n,
          refunded: 0n,
          timestamp: 2
        }
      }
    ];
    render(
      <ul>
        <HeldCancelKeys safe={SAFE} nftCount={3} />
      </ul>
    );
    await act(async () => undefined);
    expect(screen.getByText(/not this safe/).closest('span')!.textContent).toBe(
      ` (created by ${ALICE}, not this safe)`
    );
  });

  it('read nothing when the safe holds no NFT', async () => {
    const { HeldCancelKeys } =
      await import('components/Pending/HeldCancelKeys');
    const { readHeldCancelKeys } = await import('multisig/vestingReads');
    render(
      <ul>
        <HeldCancelKeys safe={SAFE} nftCount={0} />
      </ul>
    );
    await act(async () => undefined);
    expect(readHeldCancelKeys).not.toHaveBeenCalled();
  });
});

// Past tranche dates (brief of 8 Dec 2026): an agreement can date a tranche
// before the vesting is created. The form takes it as an explicit choice: it
// says what each vesting and the batch can claim at once, and Propose waits
// for a tick that stands for exactly those tranches.
describe('Create vestings with tranches in the past', () => {
  const DAY = 86400;
  const today = Math.floor(Date.now() / 1000 / DAY) * DAY;
  /** A day as the rows take it: midnight UTC, `offset` days from today's. */
  const day = (offset: number) =>
    new Date((today + offset * DAY) * 1000).toISOString().slice(0, 10);
  const pastRows = [
    `${ALICE}, ${day(-30)}, 4`,
    `${ALICE}, ${day(200)}, 6`,
    `${BOB}, ${day(-60)}, 1`,
    `${BOB}, ${day(-30)}, 2`,
    `${BOB}, ${day(200)}, 3`
  ].join('\n');
  const tick = () => screen.getByLabelText(/Some tranches are in the past/);

  it('says what each vesting and the batch can claim at once, and proposes only once ticked', async () => {
    await renderVesting();
    rows(pastRows);
    expect(
      screen.getByText(
        'Claimable as soon as it is created: 4 FOXSY-5d5f3e (1 tranche)'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Claimable as soon as it is created: 3 FOXSY-5d5f3e (2 tranches)'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Claimable as soon as it is created, in all: 7 FOXSY-5d5f3e (3 tranches of 2 vestings)'
      )
    ).toBeInTheDocument();
    expect(screen.getAllByText('(vests at creation)')).toHaveLength(3);
    expect(tick()).not.toBeChecked();
    expect(screen.getByText(/Tick the box to confirm it/)).toBeInTheDocument();
    expect(propose()).toBeDisabled();

    fireEvent.click(tick());
    expect(screen.queryByText(/Tick the box/)).not.toBeInTheDocument();
    expect(propose()).toBeEnabled();
    await act(async () => {
      fireEvent.click(propose());
    });
    expect(proposeVestings).toHaveBeenCalledTimes(1);
    const [, , input] = (proposeVestings as jest.Mock).mock.calls[0];
    // What was ticked, not a yes: the builder compares it again when it
    // builds (PTD-05 of the review of PR #47).
    expect(input.pastTicked).toBe(
      pastKeyOf(input.entries, Math.floor(Date.now() / 1000), TOKEN)
    );
    expect(input.pastTicked).not.toBe('');
    expect(input.entries).toEqual([
      {
        beneficiary: ALICE,
        schedule: trancheSchedule([
          { time: today - 30 * DAY, amount: 4n * UNIT },
          { time: today + 200 * DAY, amount: 6n * UNIT }
        ])
      },
      {
        beneficiary: BOB,
        schedule: trancheSchedule([
          { time: today - 60 * DAY, amount: UNIT },
          { time: today - 30 * DAY, amount: 2n * UNIT },
          { time: today + 200 * DAY, amount: 3n * UNIT }
        ])
      }
    ]);
  });

  // VEST-04 (audit of 8 Dec 2026): the form judged the dates on this
  // computer's clock alone. One three hours behind the network asked for no
  // tick for a tranche the network had passed.
  describe("on a computer whose clock is behind the network's", () => {
    const network = jest.requireMock('multisig/network');
    const plainFresh = network.apiFresh;
    const local = (today + DAY - 2 * 3600) * 1000;
    const clockRows = [
      `${ALICE}, ${day(1)}, 4`,
      `${ALICE}, ${day(200)}, 6`
    ].join('\n');
    const openWith = async (stamp: number) => {
      jest.spyOn(Date, 'now').mockReturnValue(local);
      network.apiFresh = async (path: string) =>
        path.startsWith('/blocks') ? [{ timestamp: stamp }] : plainFresh(path);
      await readNetworkClock();
      await renderVesting();
      rows(clockRows);
    };
    afterEach(() => {
      network.apiFresh = plainFresh;
      resetNetworkClock();
      jest.restoreAllMocks();
    });

    it('control: clocks that agree, the tranche is still to come', async () => {
      await openWith(today + DAY - 2 * 3600);
      expect(screen.queryByText('(vests at creation)')).toBeNull();
      expect(
        screen.queryByLabelText(/Some tranches are in the past/)
      ).toBeNull();
      expect(propose()).toBeEnabled();
    });

    const APART =
      /This computer's clock and the network's differ by more than a day/;
    const UNREAD = /The network's clock could not be read/;

    it('clocks more than a day apart: nothing is proposed', async () => {
      await openWith(today + 3 * DAY);
      expect(screen.getByText(APART)).toBeInTheDocument();
      // Either clock can be the wrong one (audit of 8 Dec 2026).
      expect(screen.getByText(APART).textContent).toMatch(
        /Check this computer's clock and set it if it is wrong, then load this page again\. If it is right, the time the MultiversX API gives is off: try again later\./
      );
      expect(propose()).toBeDisabled();
    });

    // Re-review of PR #48: a first clock read that failed, then clocks found
    // a day apart by the read at Propose.
    it('a clock unread is said in amber, and clocks found apart at Propose refuse the batch', async () => {
      const facts = jest.requireMock('multisig/vestingReads')
        .readVestingFacts as jest.Mock;
      await openWith(0);
      expect(screen.getByText(UNREAD)).toBeInTheDocument();
      expect(propose()).toBeEnabled();
      network.apiFresh = async (path: string) =>
        path.startsWith('/blocks')
          ? [{ timestamp: today + 3 * DAY }]
          : plainFresh(path);
      facts.mockImplementationOnce(async () => {
        await readNetworkClock();
        return mockFacts.current;
      });
      await act(async () => {
        fireEvent.click(propose());
      });
      expect(proposeVestings).not.toHaveBeenCalled();
      expect(screen.getAllByText(APART).length).toBeGreaterThan(0);
    });

    it('a date the network has passed vests at creation, and the builder is given its second', async () => {
      await openWith(today + DAY + 3600);
      expect(screen.getAllByText('(vests at creation)')).toHaveLength(1);
      expect(propose()).toBeDisabled();
      fireEvent.click(tick());
      await act(async () => {
        fireEvent.click(propose());
      });
      expect(proposeVestings).toHaveBeenCalledTimes(1);
      const [, , input] = (proposeVestings as jest.Mock).mock.calls[0];
      expect(input.now).toBe(today + DAY + 3600);
      expect(input.pastTicked).toBe(pastKeyOf(input.entries, input.now, TOKEN));
      expect(input.pastTicked).not.toBe('');
    });
  });

  it('a tick stands only for the tranches it was given: other rows untick it', async () => {
    await renderVesting();
    rows(pastRows);
    fireEvent.click(tick());
    expect(propose()).toBeEnabled();
    rows(`${pastRows}\n${BOB}, ${day(-10)}, 1`);
    expect(tick()).not.toBeChecked();
    expect(propose()).toBeDisabled();
    expect(
      screen.getByText(
        'Claimable as soon as it is created: 4 FOXSY-5d5f3e (3 tranches)'
      )
    ).toBeInTheDocument();
    // All in the future: no box at all, and nothing to tick.
    rows(`${ALICE}, ${day(200)}, 6`);
    expect(screen.queryByLabelText(/Some tranches are in the past/)).toBeNull();
    expect(screen.queryByText('(vests at creation)')).toBeNull();
    expect(propose()).toBeEnabled();
  });

  // Review of PR #47 (low): the tick's key held raw amounts only, so moving
  // the token select to another token with the same decimals kept the box
  // ticked, on a confirmation given for the first token.
  it('a tick stands for one token: picking another token unticks it', async () => {
    const OTHER = 'OTHER-a1b2c3';
    render(
      <VestingForm
        safe={SAFE}
        signer={signer}
        tokens={[
          ...tokens,
          { ...tokens[0], identifier: OTHER, ticker: 'OTHER', name: 'Other' }
        ]}
        onProposed={() => undefined}
      />
    );
    await act(async () => undefined);
    rows(pastRows);
    fireEvent.click(tick());
    expect(propose()).toBeEnabled();
    await act(async () => {
      fireEvent.change(screen.getByRole('combobox'), {
        target: { value: OTHER }
      });
    });
    expect(tick()).not.toBeChecked();
    expect(propose()).toBeDisabled();
    expect(
      screen.getByText(
        `Claimable as soon as it is created, in all: 7 ${OTHER} (3 tranches of 2 vestings)`
      )
    ).toBeInTheDocument();
  });

  it('asks again when a tranche date passes between the form and Propose', async () => {
    const soon = Date.UTC(year, 4, 1) / 1000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue((soon - 10) * 1000);
    try {
      await renderVesting();
      rows(
        [`${ALICE}, ${year}-05-01, 4`, `${ALICE}, ${year}-11-01, 6`].join('\n')
      );
      expect(
        screen.queryByLabelText(/Some tranches are in the past/)
      ).toBeNull();
      expect(propose()).toBeEnabled();
      clock.mockReturnValue((soon + 10) * 1000);
      await act(async () => {
        fireEvent.click(propose());
      });
      expect(proposeVestings).not.toHaveBeenCalled();
      expect(
        screen.getByText(/A tranche date has passed since this was shown/)
      ).toBeInTheDocument();
      expect(tick()).not.toBeChecked();
      expect(
        screen.getByText(
          'Claimable as soon as it is created: 4 FOXSY-5d5f3e (1 tranche)'
        )
      ).toBeInTheDocument();
    } finally {
      clock.mockRestore();
    }
  });
});
