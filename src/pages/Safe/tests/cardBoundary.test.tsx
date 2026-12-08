// A card whose checks throw while drawn (VEST-01, audit of 8 Dec 2026): the
// app had no boundary, so one card took the whole page down for every
// visitor. Now that card says so in red and holds Sign and Carry it out;
// every other card stays, and Discard stays on that one.
jest.mock(
  'multisig/network',
  () => require('../../../multisig/tests/contractsMock').contractsNetworkMock
);
jest.mock('lib', () => require('../../../__audit__/display/mocks').libMock);
jest.mock('multisig/actions', () => ({
  ...require('../../../__audit__/display/mocks').actionsMock,
  signAction: jest.fn(async () => undefined),
  proposeVestings: jest.fn(),
  proposeCancelVesting: jest.fn(),
  handOverSafe: jest.fn()
}));
jest.mock('components/Pending/ActionChecks', () => {
  const actual = jest.requireActual('components/Pending/ActionChecks');
  return {
    ...actual,
    ActionChecks: (props: { action: { actionId: number } }) => {
      if (mockBroken.has(props.action.actionId))
        throw new Error('nothing to draw it with');
      return actual.ActionChecks(props);
    }
  };
});
import '../../../__audit__/display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { signAction } from 'multisig/actions';
import { Safe } from 'pages/Safe/Safe';
import {
  ALICE,
  BOB,
  CAROL,
  SAFE,
  useChain
} from '../../../__audit__/display/fixtures';
import { connectAs } from '../../../__audit__/display/mocks';

const mockBroken = new Set<number>();
const UNIT = 10n ** 18n;
const BROKEN = /The checks of this action could not be shown/;

const settle = async (ms: number) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};

/** A button of the card numbered `id`, or undefined when it has none. */
const buttonOf = (id: number, name: string) => {
  let box: HTMLElement | null = screen.getByText(`#${id}`);
  while (box && !box.querySelector('button')) box = box.parentElement;
  return [...(box?.querySelectorAll('button') ?? [])].find(
    (candidate) => candidate.textContent === name
  ) as HTMLButtonElement | undefined;
};

const open = async () => {
  useChain({
    quorum: 1,
    board: [ALICE, BOB, CAROL],
    roles: { [BOB]: 2 },
    pending: [
      {
        id: 5,
        action: { kind: 'SendTransferExecute', to: ALICE, egld: UNIT },
        signers: []
      },
      {
        id: 6,
        action: { kind: 'SendTransferExecute', to: CAROL, egld: UNIT },
        signers: []
      },
      {
        id: 7,
        action: { kind: 'SendTransferExecute', to: CAROL, egld: 2n * UNIT },
        signers: [ALICE]
      }
    ]
  });
  render(
    <MemoryRouter initialEntries={[`/safe/${SAFE}`]}>
      <Routes>
        <Route path='/safe/:address' element={<Safe />} />
      </Routes>
    </MemoryRouter>
  );
  for (let round = 0; round < 6; round++) await settle(1000);
};

let quiet: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockBroken.clear();
  (signAction as jest.Mock).mockClear();
  connectAs(BOB);
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  quiet.mockRestore();
  jest.useRealTimers();
});

describe('a card that cannot be drawn', () => {
  it('control: every card drawn, every Sign live', async () => {
    await open();
    expect(screen.queryByText(BROKEN)).toBeNull();
    expect(buttonOf(5, 'Sign')).toBeEnabled();
    expect(buttonOf(6, 'Sign')).toBeEnabled();
    expect(buttonOf(7, 'Carry it out')).toBeEnabled();
  });

  it('says so in red and holds its own Sign; the page and every other card stay', async () => {
    mockBroken.add(6);
    await open();
    expect(screen.getAllByText(BROKEN)).toHaveLength(1);
    expect(buttonOf(6, 'Sign')).toBeDisabled();
    expect(buttonOf(6, 'Discard')).toBeEnabled();
    expect(buttonOf(5, 'Sign')).toBeEnabled();
    expect(buttonOf(7, 'Carry it out')).toBeEnabled();
    // A press on the broken card sends nothing, even if a button were live.
    buttonOf(6, 'Sign')!.disabled = false;
    act(() => buttonOf(6, 'Sign')!.click());
    await settle(0);
    expect(signAction).not.toHaveBeenCalled();
  });

  it('holds Carry it out on a card that has its signatures', async () => {
    mockBroken.add(7);
    await open();
    expect(buttonOf(7, 'Carry it out')).toBeDisabled();
    expect(buttonOf(5, 'Sign')).toBeEnabled();
  });
});
