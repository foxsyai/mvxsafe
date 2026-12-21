/**
 * F-fbdd3a851c: a token sent by a stranger replaces the EGLD balance on a
 * safe's card in the list.
 *
 * The card leads with featuredToken (src/multisig/reads.ts): the best priced
 * token whatever it is worth, or a lone token with no price. Anyone can send a
 * safe a token, under an identifier and in an amount of their choosing. The
 * card then showed that token's identifier and amount where the EGLD balance
 * was, and the EGLD balance was gone from the list: a safe that holds 3.5
 * EGLD read as one that holds a million of "USDC-ffffff".
 *
 * Run, from the app folder: npx jest src/__audit__/dec21/web/F-fbdd3a851c.test.tsx
 */
import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Safes } from 'pages/Safes/Safes';

const SAFE = 'erd1qqqqqqqqqqqqqpgq4a8ursp5sf376rpqecz89p56pzjh9cv76qlsljglrq';

jest.mock('lib', () => ({
  useGetIsLoggedIn: () => false,
  useGetAccount: () => ({ address: '', nonce: 0 })
}));
jest.mock('components/Address', () => ({
  AddressLine: ({ address }: { address: string }) => <span>{address}</span>
}));
// The network never answers, so what the list shows is what the cache held.
jest.mock('multisig/reads', () => ({
  ...jest.requireActual('multisig/reads'),
  readCard: jest.fn(() => new Promise(() => undefined)),
  readUserRole: jest.fn(() => new Promise(() => undefined))
}));

const token = (valueUsd?: number) => ({
  identifier: 'USDC-ffffff',
  ticker: 'USDC',
  name: 'USDC',
  balance: '1000000',
  decimals: 0,
  amount: 1_000_000,
  ...(valueUsd === undefined ? {} : { valueUsd })
});

const open = (tokens: unknown[]) => {
  window.localStorage.setItem(
    'mvxsafe.savedSafes',
    JSON.stringify([{ name: 'Watched', address: SAFE }])
  );
  window.sessionStorage.setItem(
    'mvxsafe.cards',
    JSON.stringify({
      [SAFE]: {
        address: SAFE,
        tokens,
        egld: 3.5,
        quorum: 2,
        worthUsd: 0,
        boardSize: 3
      }
    })
  );
  return render(
    <MemoryRouter>
      <Safes />
    </MemoryRouter>
  );
};

afterEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

test('control: a safe with no token shows its EGLD', () => {
  open([]);
  expect(screen.getByText('EGLD')).toBeInTheDocument();
  expect(screen.getByText('3.50')).toBeInTheDocument();
});

test('a lone token with no price does not take the place of the EGLD', () => {
  open([token()]);
  expect(screen.getByText('EGLD')).toBeInTheDocument();
  expect(screen.getByText('3.50')).toBeInTheDocument();
});

test('a lone token with no price is said to have none', () => {
  open([token()]);
  expect(screen.getByText('USDC-ffffff')).toBeInTheDocument();
  expect(screen.getByText(/no price known/)).toBeInTheDocument();
});

test('a priced token does not take the place of the EGLD either', () => {
  open([token(0.01)]);
  expect(screen.getByText('EGLD')).toBeInTheDocument();
  expect(screen.getByText('3.50')).toBeInTheDocument();
  expect(screen.getByText('USDC-ffffff')).toBeInTheDocument();
});
