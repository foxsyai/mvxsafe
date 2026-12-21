// F-84801e5b93, the chosen key and a key named while the list is not there
// (review of the merged fixes, 21 Dec 2026).
//
// "Read the keys again" forgot the keys read on their own but not the key
// chosen: a key past the first ones came back not read, still chosen, and the
// form said "The vesting of this key is being read." with nothing reading it.
// And while the list was still loading, or could not be read, a key named by
// its identifier was read but shown nowhere, so it could not be chosen.
//
// Expected: reading the keys again clears the choice; a key named by its
// identifier is shown, and can be proposed, whether or not the list is there.
jest.mock('multisig/network', () => {
  const base = require('../../display/fixtures').networkMock;
  return {
    ...base,
    api: async (path: string) => {
      const nfts = /^\/accounts\/[^/?]+\/nfts\?(.*)$/.exec(path);
      if (nfts) {
        // The list that never comes: a queue full of other reads.
        if (mockHeld.listHangs) await new Promise(() => undefined);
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
  listHangs: boolean;
  vesting: VestingState | null;
} = { keys: [], beyond: [], listHangs: false, vesting: null };

const keyOf = (nonce: number) => ({
  identifier: keyIdentifier(pin.cancelKey, nonce),
  nonce,
  collection: pin.cancelKey
});

beforeEach(() => {
  mockHeld.keys = Array.from({ length: HELD }, (_, at) => keyOf(at + 1));
  mockHeld.beyond = [keyOf(10001)];
  mockHeld.listHangs = false;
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
const radioOf = (nonce: number) =>
  (
    screen
      .getByText(keyIdentifier(pin.cancelKey, nonce))
      .closest('label') as HTMLElement
  ).querySelector('input') as HTMLInputElement;

it('control: a key past the first ones, chosen, is read and stays chosen', async () => {
  await renderForm();
  fireEvent.click(radioOf(250));
  await settle();
  expect(readVestingOfCancelKey).toHaveBeenCalledWith(pin, 250);
  expect(radioOf(250)).toBeChecked();
});

it('"Read the keys again" clears the choice: nothing says a key is being read when nothing reads it', async () => {
  await renderForm();
  fireEvent.click(radioOf(250));
  await settle();
  fireEvent.click(screen.getByRole('button', { name: 'Read the keys again' }));
  await settle();
  expect(
    screen.queryByText('The vesting of this key is being read.')
  ).not.toBeInTheDocument();
  expect(radioOf(250)).not.toBeChecked();
});

it('a key named by its identifier while the list is not there is shown and can be proposed', async () => {
  mockHeld.listHangs = true;
  await renderForm();
  expect(screen.queryAllByRole('radio')).toHaveLength(0);
  fireEvent.change(screen.getByLabelText(/cancel key by its identifier/i), {
    target: { value: keyIdentifier(pin.cancelKey, 10001) }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Read this key' }));
  await settle();
  expect(screen.getByText(/stops vesting #77/)).toBeInTheDocument();
  // The only key on the form: the list never came.
  expect(screen.getByRole('radio')).toBeChecked();
  expect(propose()).toBeEnabled();
});
