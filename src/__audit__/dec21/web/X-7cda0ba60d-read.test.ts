/**
 * X-7cda0ba60d, the read: a safe's card for the list drops the word that its
 * token read stopped at the limit.
 *
 * readBalances reads at most MAX_TOKENS tokens and says how many lie past
 * them (FND-03). Anyone can send a safe tokens whose identifiers sort before
 * the real one, so past the limit the real one is not read. The safe's page
 * and the Send form say so; readCard built the list's card from the tokens
 * alone, and the list could not.
 *
 * Run, from the app folder: npx jest src/__audit__/dec21/web/X-7cda0ba60d-read.test.ts
 */
jest.mock('multisig/network', () => {
  const { networkMock } = require('../../display/fixtures');
  const scene: any = ((globalThis as any).__tokens = { all: [] });
  return {
    ...networkMock,
    api: async (path: string) => {
      const tokens = /^\/accounts\/[^/]+\/tokens(\/count)?(\?(.*))?$/.exec(
        path
      );
      if (tokens) {
        if (tokens[1]) return scene.all.length;
        const params = new URLSearchParams(tokens[3] ?? '');
        const from = Number(params.get('from') ?? 0);
        const size = Number(params.get('size') ?? 25);
        return scene.all.slice(from, from + size);
      }
      return networkMock.api(path);
    }
  };
});
jest.mock('lib', () => require('../../display/mocks').libMock);

import { MAX_TOKENS, readCard } from 'multisig/reads';
import { ALICE, BOB, CAROL, SAFE, useChain } from '../../display/fixtures';

const junk = (count: number) =>
  Array.from({ length: count }, (_, at) => ({
    identifier: `AAA${at.toString(36).toUpperCase().padStart(3, '0')}-${at.toString(16).padStart(6, '0')}`,
    balance: '1',
    decimals: 0
  }));

beforeEach(() => {
  (globalThis as any).__tokens.all = [];
  useChain({ quorum: 2, board: [ALICE, BOB, CAROL], pending: [] });
});

test('control: a safe with few tokens has none left unread', async () => {
  (globalThis as any).__tokens.all = junk(3);
  const card = await readCard(SAFE);
  expect(card.tokens).toHaveLength(3);
  expect(card.tokensNotRead).toBe(0);
});

test('past the limit, the card says how many tokens were not read', async () => {
  (globalThis as any).__tokens.all = junk(MAX_TOKENS + 50);
  const card = await readCard(SAFE);
  expect(card.tokens).toHaveLength(MAX_TOKENS);
  expect(card.tokensNotRead).toBe(50);
});
