/**
 * X-7cda0ba60d, the list: a safe's card does not say that its token read
 * stopped at the limit.
 *
 * Past MAX_TOKENS a stranger's tokens can push the real one out of what was
 * read, and the card then shows another token, or none, with nothing to say
 * that some were not read. The safe's page says so (FND-03); the card did
 * not, and a card kept for the session lost the count too.
 *
 * Run, from the app folder: npx jest src/__audit__/dec21/web/X-7cda0ba60d-card.test.tsx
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

const open = (tokensNotRead: number | null) => {
  window.localStorage.setItem(
    'mvxsafe.savedSafes',
    JSON.stringify([{ name: 'Watched', address: SAFE }])
  );
  window.sessionStorage.setItem(
    'mvxsafe.cards',
    JSON.stringify({
      [SAFE]: {
        address: SAFE,
        tokens: [
          { identifier: 'AAA000-000000', amount: 1, balance: '1', decimals: 0 }
        ],
        tokensNotRead,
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

test('control: a card with every token read says nothing more', () => {
  open(0);
  expect(screen.getByText('2 of 3')).toBeInTheDocument();
  expect(screen.queryByText(/not read/)).toBeNull();
});

test('a card whose token read stopped short says so', () => {
  open(50);
  expect(screen.getByText(/50 more tokens were not read/)).toBeInTheDocument();
});

test('and says so when the API did not say how many more there are', () => {
  open(null);
  expect(screen.getByText(/did not say how many more/)).toBeInTheDocument();
});
