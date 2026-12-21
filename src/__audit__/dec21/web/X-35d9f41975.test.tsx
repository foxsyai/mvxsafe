/**
 * X-35d9f41975: the address of a refused sign-in stays in the first board row
 * of the Create form.
 *
 * The person creating a safe is usually on its board, so the form fills its
 * first empty row with the connected address. sdk-dapp puts the address a
 * wallet named in its store before the sign-in is proven (provenSignIn), and
 * a refused one is then logged out; but the row kept the address. Signed in
 * again with the right wallet, the row is no longer empty and is left alone:
 * the safe would be created with the stranger's address on its board. The
 * same rest stays, with no attacker, after a switch from one wallet to
 * another.
 *
 * Run, from the app folder: npx jest src/__audit__/dec21/web/X-35d9f41975.test.tsx
 */
import '../../web/fixSetImmediate';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Create } from 'pages/Create/Create';

const NAMED = 'erd1v6zzkkmhhq9vrtyedy0xwmzdnme8tzj5pvcvlnrys87zmkunxezsvh4kq3';
const MINE = 'erd1u05m7s9u4dthgzzgxd0795kaxpadhj93yv24nydjczw832a66qlsgw5esx';
const TYPED = 'erd1cus9zpgyg8ztpvr48j8w8lqack3u7gtlnxlum22cdl0k0vfwm3eq54npug';

jest.mock('lib', () => ({
  useGetIsLoggedIn: () => Boolean((globalThis as any).__session.address),
  useGetAccount: () => ({
    address: (globalThis as any).__session.address,
    nonce: 1
  })
}));
jest.mock('components/ConnectButton', () => ({ ConnectButton: () => null }));

const session = (address: string) => {
  (globalThis as any).__session = { address };
};

const page = () => (
  <MemoryRouter>
    <Create />
  </MemoryRouter>
);

/** The board rows, top to bottom. */
const rows = () =>
  (screen.getAllByPlaceholderText('erd1...') as HTMLInputElement[]).map(
    (row) => row.value
  );

beforeEach(() => {
  window.localStorage.clear();
  session('');
});

test('control: the connected address fills the first empty row', async () => {
  session(MINE);
  await act(async () => {
    render(page());
  });
  expect(rows()[0]).toBe(MINE);
});

test('a sign-in that ends takes its address out of the row it filled', async () => {
  session(NAMED);
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(page());
  });
  expect(rows()[0]).toBe(NAMED);
  // Refused, and logged out.
  session('');
  await act(async () => {
    view!.rerender(page());
  });
  expect(rows()).not.toContain(NAMED);
  // Signed in again, with the right wallet.
  session(MINE);
  await act(async () => {
    view!.rerender(page());
  });
  expect(rows()[0]).toBe(MINE);
  expect(rows()).not.toContain(NAMED);
});

test('a switch to another wallet replaces the address it filled', async () => {
  session(NAMED);
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(page());
  });
  session(MINE);
  await act(async () => {
    view!.rerender(page());
  });
  expect(rows()[0]).toBe(MINE);
  expect(rows()).not.toContain(NAMED);
});

test('control: a row the visitor typed in is never emptied', async () => {
  session(MINE);
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(page());
  });
  fireEvent.change(screen.getAllByPlaceholderText('erd1...')[0], {
    target: { value: TYPED }
  });
  session('');
  await act(async () => {
    view!.rerender(page());
  });
  expect(rows()[0]).toBe(TYPED);
});
