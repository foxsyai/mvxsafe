// F-84801e5b93 (audit of 21 Dec 2026): anyone can hold up the "Cancel a
// vesting" form by sending the safe many cancel keys of their own.
//
// The form showed nothing until the vesting of every key the safe holds had
// been read, two views a key at four reads a second: 1,000 strangers' keys are
// some eight minutes of "Reading the safe's cancel keys...", 10,000 over an
// hour. A key could be chosen only from that list, which stops at the API's
// window of 10,000, and the call form refuses token transfers: a real key
// past the window could not be cancelled from the site at all.
//
// Expected: the keys show as soon as they are listed and their vestings as
// they are read; choosing a key reads that one at once; and a key can be named
// by its identifier, which reads only that vesting after checking that the
// safe holds the key.
jest.mock('multisig/network', () => {
  const base = require('../../display/fixtures').networkMock;
  return {
    ...base,
    api: async (path: string) => {
      const nfts = /^\/accounts\/[^/?]+\/nfts\?(.*)$/.exec(path);
      if (nfts) {
        const params = new URLSearchParams(nfts[1]);
        const size = Number(params.get('size') ?? 25);
        const from = Number(params.get('from') ?? 0);
        return mockHeld.keys.slice(from, from + size);
      }
      const one = /^\/accounts\/[^/?]+\/nfts\/([^/?]+)$/.exec(path);
      if (one) {
        const held = mockHeld.beyond.find((key) => key.identifier === one[1]);
        if (!held) throw new Error(`${path} answered 404`);
        return { ...held, balance: '1' };
      }
      return base.api(path);
    },
    networkProvider: {
      ...base.networkProvider,
      queryContract: async (query: {
        function: string;
        arguments?: Uint8Array[];
      }) => {
        const bytes = query.arguments?.[0] ?? new Uint8Array(0);
        const nonce = bytes.reduce((sum, byte) => sum * 256 + byte, 0);
        // The views of the keys past the first two never answer: a queue
        // full of other reads, as far as the form can tell.
        if (nonce > 2) await new Promise(() => undefined);
        return {
          function: query.function,
          returnCode: 'ok',
          returnMessage: '',
          returnDataParts: [new Uint8Array(0)]
        };
      }
    }
  };
});
jest.mock('multisig/actions', () => ({
  proposeCancelVesting: jest.fn(async () => 'session')
}));
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  readVestingFacts: jest.fn(async () => ({
    codeHash:
      '0e9ebff7c674c9fa4fb7c950a6edfb239a63ba688e88663b2f606ab45db04246',
    creationPaused: false,
    claimKeyIssued: true,
    cancelKeyIssued: true,
    claimKeyCollection: 'VESTKEY-8f217c',
    cancelKeyCollection: 'VESTCANCEL-bd731d',
    fee: 0n,
    tokenFeeBps: 0,
    safePayableBySc: true,
    safeBalance: 0n,
    safeEgld: 10n ** 18n
  })),
  // The vesting of a key named by its identifier, read on its own.
  readVestingOfCancelKey: jest.fn(async (_pin: unknown, nonce: number) =>
    nonce === 10001 ? mockHeld.vesting : null
  )
}));

import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { CancelVestingForm } from 'components/Propose/CancelVestingForm';
import { proposeCancelVesting } from 'multisig/actions';
import { keyIdentifier, mvxvestFor, trancheSchedule } from 'multisig/vesting';
import { readVestingOfCancelKey, VestingState } from 'multisig/vestingReads';
import { ALICE, BOB, SAFE } from '../../display/fixtures';

const pin = mvxvestFor('devnet')!;
const UNIT = 10n ** 18n;
const year = new Date().getUTCFullYear() + 1;
const HELD = 300;

const mockHeld: {
  keys: { identifier: string; nonce: number; collection: string }[];
  beyond: { identifier: string; nonce: number; collection: string }[];
  vesting: VestingState | null;
} = { keys: [], beyond: [], vesting: null };

const keyOf = (nonce: number) => ({
  identifier: keyIdentifier(pin.cancelKey, nonce),
  nonce,
  collection: pin.cancelKey
});

beforeEach(() => {
  mockHeld.keys = Array.from({ length: HELD }, (_, at) => keyOf(at + 1));
  mockHeld.beyond = [keyOf(10001)];
  mockHeld.vesting = {
    id: 77,
    creator: SAFE,
    beneficiary: BOB,
    token: 'FOXSY-5d5f3e',
    total: 10n * UNIT,
    schedule: trancheSchedule([
      { time: Date.UTC(year, 4, 1) / 1000, amount: 10n * UNIT }
    ]),
    cancelable: true,
    createdAt: 1,
    claimNonce: 9,
    cancelNonce: 10001,
    label: 'Grants',
    claimed: 0n,
    cancelledAt: 0,
    vested: 0n,
    claimable: 0n,
    finalAmount: 0n,
    refunded: 0n,
    timestamp: 2
  };
  (proposeCancelVesting as jest.Mock).mockClear();
});

const settle = async () => {
  for (let round = 0; round < 10; round++) await act(async () => undefined);
};

const renderForm = async () => {
  render(
    <CancelVestingForm
      safe={SAFE}
      signer={{ address: ALICE, nonce: 1 }}
      onProposed={() => undefined}
    />
  );
  await settle();
};

const propose = () => screen.getByRole('button', { name: 'Propose' });

describe('F-84801e5b93: the Cancel form does not wait for every key', () => {
  it('shows the keys as soon as they are listed, and each vesting as it is read', async () => {
    await renderForm();
    expect(screen.getAllByRole('radio')).toHaveLength(HELD);
    expect(
      screen.getAllByText(/mvxvest knows no vesting for this key/)
    ).toHaveLength(2);
  });

  it('choosing a key not read yet reads that one at once', async () => {
    await renderForm();
    const label = screen
      .getByText(keyIdentifier(pin.cancelKey, 250))
      .closest('label') as HTMLElement;
    fireEvent.click(label.querySelector('input') as HTMLInputElement);
    await settle();
    expect(readVestingOfCancelKey).toHaveBeenCalledWith(pin, 250);
    expect(label).toHaveTextContent('mvxvest knows no vesting for this key');
  });

  it('a key named by its identifier, past the list, can be cancelled', async () => {
    await renderForm();
    fireEvent.change(screen.getByLabelText(/cancel key by its identifier/i), {
      target: { value: keyIdentifier(pin.cancelKey, 10001) }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Read this key' }));
    await settle();
    expect(screen.getByText(/stops vesting #77/)).toBeInTheDocument();
    expect(propose()).toBeEnabled();
    await act(async () => {
      fireEvent.click(propose());
    });
    expect(proposeCancelVesting).toHaveBeenCalledWith(
      expect.anything(),
      SAFE,
      expect.objectContaining({ collection: pin.cancelKey, nonce: 10001 })
    );
  });

  it('a key the safe does not hold is refused', async () => {
    await renderForm();
    fireEvent.change(screen.getByLabelText(/cancel key by its identifier/i), {
      target: { value: keyIdentifier(pin.cancelKey, 20002) }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Read this key' }));
    await settle();
    expect(screen.getByText(/does not hold/)).toBeInTheDocument();
    expect(propose()).toBeDisabled();
  });
});
