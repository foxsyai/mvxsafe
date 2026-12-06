// One wallet prompt at a time in the propose panel, and in every form in it
// (audit FIN-WEB-05, 5 Dec 2026): a prompt opens only when none is open, and
// one given up with "start over" and answered later frees nothing.
jest.mock(
  'multisig/network',
  () => require('./contractsMock').contractsNetworkMock
);
jest.mock('multisig/actions', () => ({
  proposeUpgrade: jest.fn(),
  proposeCall: jest.fn(),
  deploySource: jest.fn()
}));

import '../../__audit__/display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen
} from '@testing-library/react';
import { CallForm } from 'components/Propose/CallForm';
import { usePromptGate } from 'components/Propose/shared';
import { UpgradeForm } from 'components/Propose/UpgradeForm';
import { deploySource, proposeCall, proposeUpgrade } from 'multisig/actions';
import { codeHashOf, predictSafeAddress } from 'multisig/legacyCalls';
import { ALICE, CAROL, SAFE } from '../../__audit__/display/fixtures';
import { contract, mockAccounts, mockCode, mockTrial } from './contractsMock';

const TARGET = predictSafeAddress(CAROL, 40);
const SOURCE = predictSafeAddress(ALICE, 60);
const NEW_CODE = mockCode('new');
const OLD_CODE = mockCode('old');
const signer = { address: ALICE, nonce: 1 };

/** A wallet prompt the test answers when it says. */
const prompts: {
  resolve: (value: unknown) => void;
  reject: (e: Error) => void;
}[] = [];
const held = () =>
  new Promise((resolve, reject) => prompts.push({ resolve, reject }));

beforeEach(() => {
  jest.clearAllMocks();
  prompts.length = 0;
  mockAccounts[TARGET] = contract({ owner: SAFE, hash: OLD_CODE });
  mockAccounts[SOURCE] = contract({
    owner: ALICE,
    hash: NEW_CODE,
    upgradeable: false
  });
  mockTrial.answer = async () => ({ gasLimit: 3800000 });
});
afterEach(() => {
  jest.useRealTimers();
});

/** What the page was told last. */
const lastCall = (spy: jest.Mock) => spy.mock.calls[spy.mock.calls.length - 1];

const type = (placeholder: string | RegExp, value: string, nth = 0) =>
  fireEvent.change(screen.getAllByPlaceholderText(placeholder)[nth], {
    target: { value }
  });

describe('the gate', () => {
  test('a second prompt does not open while one is open', () => {
    const busy = jest.fn();
    const { result, rerender } = renderHook(() => usePromptGate(busy));
    let first = 0;
    act(() => {
      first = result.current.open();
    });
    rerender();
    expect(first).not.toBe(0);
    expect(result.current.prompting).toBe(true);
    expect(result.current.open()).toBe(0);
    act(() => result.current.close(first));
    rerender();
    expect(result.current.prompting).toBe(false);
    expect(busy.mock.calls).toEqual([[true], [false]]);
  });

  test('a prompt given up and answered after a newer one opened frees nothing', () => {
    const busy = jest.fn();
    const { result } = renderHook(() => usePromptGate(busy));
    let first = 0;
    let second = 0;
    act(() => {
      first = result.current.open();
    });
    act(() => result.current.giveUp());
    act(() => {
      second = result.current.open();
    });
    expect(second).not.toBe(0);
    expect(result.current.newerOpen(first)).toBe(true);
    expect(result.current.isMine(first)).toBe(false);
    act(() => result.current.close(first));
    expect(result.current.prompting).toBe(true);
    expect(lastCall(busy)).toEqual([true]);
    act(() => result.current.close(second));
    expect(result.current.prompting).toBe(false);
    expect(lastCall(busy)).toEqual([false]);
  });
});

test('in a form: a prompt given up with "start over" and answered late leaves the newer one waiting', async () => {
  (proposeCall as jest.Mock).mockImplementation(held);
  const busy = jest.fn();
  render(
    <CallForm
      safe={SAFE}
      signer={signer}
      onBusyChange={busy}
      onProposed={jest.fn()}
    />
  );
  type('erd1qqqqqqqqqqqqqpgq...', TARGET);
  type('setFee', 'setFee');
  await screen.findByText(/it works and needs/, {}, { timeout: 4000 });

  jest.useFakeTimers();
  const propose = () => screen.getByRole('button', { name: 'Propose' });
  await act(async () => {
    fireEvent.click(propose());
  });
  await act(async () => {
    jest.advanceTimersByTime(25_000);
  });
  fireEvent.click(screen.getByRole('button', { name: 'start over' }));
  await act(async () => {
    fireEvent.click(propose());
  });
  expect(proposeCall).toHaveBeenCalledTimes(2);

  // The first, given up, is refused in the wallet at last.
  await act(async () => {
    prompts[0].reject(new Error('User rejected the request'));
  });
  expect(
    screen.getByRole('button', { name: 'Waiting for your wallet...' })
  ).toBeDisabled();
  expect(lastCall(busy)).toEqual([true]);
  expect(screen.queryByText(/rejected|refused/i)).toBeNull();

  // The newer one is answered: now the form and the page are free.
  await act(async () => {
    prompts[1].resolve('session');
  });
  expect(lastCall(busy)).toEqual([false]);
});

test('in the upgrade form: no source is deployed while the proposal waits for the wallet', async () => {
  (proposeUpgrade as jest.Mock).mockImplementation(held);
  render(<UpgradeForm safe={SAFE} signer={signer} onProposed={jest.fn()} />);
  type('erd1qqqqqqqqqqqqqpgq...', TARGET, 0);
  type('erd1qqqqqqqqqqqqqpgq...', SOURCE, 1);
  type('64 hex characters from the release', NEW_CODE);
  await screen.findByText(
    'What the signers will be shown:',
    {},
    { timeout: 3000 }
  );
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Propose' }));
  });
  expect(proposeUpgrade).toHaveBeenCalledTimes(1);

  // The deploy panel, with a good file and its hash.
  fireEvent.click(
    screen.getByRole('button', {
      name: 'No source yet? Deploy one from a .wasm file'
    })
  );
  const wasm = new Uint8Array(
    readFileSync(join(__dirname, '../../../public/contracts/multisig.wasm'))
  );
  const file = new File([wasm], 'multisig.wasm');
  (file as any).arrayBuffer = async () =>
    wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength);
  await act(async () => {
    fireEvent.change(
      document.querySelector('input[type=file]') as HTMLInputElement,
      { target: { files: [file] } }
    );
  });
  type('64 hex characters from the release', codeHashOf(wasm), 0);
  expect(
    screen.getByText('Matches the code hash of the file.')
  ).toBeInTheDocument();

  const deploy = screen.getByRole('button', { name: 'Deploy the source' });
  expect(deploy).toBeDisabled();
  fireEvent.click(deploy);
  expect(deploySource).not.toHaveBeenCalled();
});
