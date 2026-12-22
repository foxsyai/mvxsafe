/**
 * A price nobody could sell at counted as a safe's worth (audit follow-up,
 * 22 Dec 2026).
 *
 * The API gives a token's value even when its pools hold almost nothing next
 * to its market cap, and says so with isLowLiquidity. mvxsafe dropped the
 * mark: anyone could send a safe such a token and it led the safe's card and
 * tile and swelled the total. Read live that day: one holding of ONE-f9954f at
 * 93,125 dollars, with 145 dollars in its pools.
 *
 * Expected: the token is listed with its amount, its value is not counted and
 * does not make it lead, and the page says why no value is shown.
 */
jest.mock('multisig/network', () => {
  const { networkMock } = require('../../display/fixtures');
  const scene: any = ((globalThis as any).__held = { all: [] });
  return {
    ...networkMock,
    api: async (path: string) => {
      if (/^\/accounts\/[^/]+\/tokens\?/.test(path)) return scene.all;
      if (/^\/accounts\/[^/]+\/tokens\/count/.test(path))
        return scene.all.length;
      return networkMock.api(path);
    }
  };
});
jest.mock('lib', () => require('../../display/mocks').libMock);
jest.mock('multisig/actions', () => require('../../display/mocks').actionsMock);

import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { featuredToken, readBalances, worthOf } from 'multisig/reads';
import { Safes } from 'pages/Safes/Safes';
import { ALICE, BOB, CAROL, SAFE, useChain } from '../../display/fixtures';
import { connectAs, renderSafe } from '../../display/renderSafe';

const thin = {
  identifier: 'ONE-f9954f',
  balance: '16233642000000000000000000',
  decimals: 18,
  valueUsd: 93125.1,
  isLowLiquidity: true
};
const sound = {
  identifier: 'TOKEN-abc123',
  balance: '5000000000000000000',
  decimals: 18,
  valueUsd: 1000
};

beforeEach(() => {
  (globalThis as any).__held.all = [thin, sound];
  useChain({ quorum: 2, board: [ALICE, BOB, CAROL], pending: [] });
  window.localStorage.clear();
  window.sessionStorage.clear();
});

test('a low-liquidity value is not in the total', async () => {
  const { tokens } = await readBalances(SAFE);
  expect(worthOf(0, tokens, 10)).toBe(1000);
});

test('a low-liquidity token does not lead a safe that holds a sound one', async () => {
  const { tokens } = await readBalances(SAFE);
  expect(tokens[0].identifier).toBe('TOKEN-abc123');
  expect(featuredToken(tokens)?.identifier).toBe('TOKEN-abc123');
});

test('control: the token is still listed, with its amount', async () => {
  const { tokens } = await readBalances(SAFE);
  const held = tokens.find((token) => token.identifier === 'ONE-f9954f');
  expect(held?.amount).toBe(16233642);
});

test("the safe's page lists it without a value and says why", async () => {
  connectAs(ALICE);
  await renderSafe(SAFE);
  expect(await screen.findByText('ONE-f9954f')).toBeInTheDocument();
  expect(
    screen.getByText('low liquidity, value not shown')
  ).toBeInTheDocument();
  expect(document.body.textContent).not.toContain('93,125');
});

test('the card kept for the list still says why', () => {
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
          {
            identifier: 'ONE-f9954f',
            ticker: 'ONE',
            name: 'One',
            balance: thin.balance,
            decimals: 18,
            amount: 16233642,
            lowLiquidity: true
          }
        ],
        egld: 3.5,
        quorum: 2,
        worthUsd: 0,
        boardSize: 3
      }
    })
  );
  render(
    <MemoryRouter>
      <Safes />
    </MemoryRouter>
  );
  expect(
    screen.getByText('low liquidity, value not shown')
  ).toBeInTheDocument();
});
