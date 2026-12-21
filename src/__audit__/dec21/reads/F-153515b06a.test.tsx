// F-153515b06a and F-4c374c3056 (audit of 21 Dec 2026): cancel keys sent by
// anyone fill the page's one read queue.
//
// Anyone can create small cancelable vestings on mvxvest and send their cancel
// keys to a safe. The safe page mounts the holdings (HeldCancelKeys) on every
// visit, and readHeldCancelKeys read the vesting of every key the safe holds,
// up to 10,000, two views a key, all of them put in the app's one FIFO queue at
// once (Promise.all). At four reads a second, 1,000 keys are 2,000 views and
// more than eight minutes, and every read asked for after them (the checks
// that release Sign, a Refresh) waits behind them. Closing the page left them
// all in the queue.
//
// Expected: the holdings count every key, read the vestings of a few only
// (20) without being asked, and the rest on demand; never more than a few
// views wait in the queue at once, so what is asked later is not stuck behind
// them; and a page that is closed stops asking.
//
// The network mock lists keys the way the real API pages them and gives the
// views a `cached` that, like the real queue, runs three at a time; it counts
// the views asked and how many wait at once.
jest.mock('multisig/network', () => {
  const base = require('../../display/fixtures').networkMock;
  let slots = 0;
  const waiting: (() => void)[] = [];
  const take = () =>
    new Promise<void>((resolve) => {
      if (slots < 3) {
        slots++;
        resolve();
      } else waiting.push(resolve);
    });
  const give = () => {
    const next = waiting.shift();
    if (next) next();
    else slots--;
  };
  return {
    ...base,
    cached: async <T,>(key: string, work: () => Promise<T>): Promise<T> => {
      const view = key.startsWith('mvxvest:');
      if (view) {
        mockReads.queued++;
        mockReads.mostQueued = Math.max(mockReads.mostQueued, mockReads.queued);
      }
      await take();
      try {
        return await work();
      } finally {
        give();
        if (view) mockReads.queued--;
      }
    },
    api: async (path: string) => {
      const nfts = /^\/accounts\/[^/?]+\/nfts\?(.*)$/.exec(path);
      if (nfts) {
        const params = new URLSearchParams(nfts[1]);
        const size = Number(params.get('size') ?? 25);
        const from = Number(params.get('from') ?? 0);
        if (from + size > 10000) throw new Error(`${path} answered 400`);
        return mockReads.keys.slice(from, from + size);
      }
      return base.api(path);
    },
    networkProvider: {
      ...base.networkProvider,
      queryContract: async (query: { function: string }) => {
        if (query.function === 'getVestingByCancelNonce') mockReads.asked++;
        // A view takes a moment to answer, as on the real network.
        await new Promise((resolve) => setTimeout(resolve, mockReads.delay));
        return {
          function: query.function,
          returnCode: 'ok',
          returnMessage: '',
          // 0: mvxvest knows no vesting for the key. How many are asked is
          // what this finding is about.
          returnDataParts: [new Uint8Array(0)]
        };
      }
    }
  };
});

import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { HeldCancelKeys } from 'components/Pending/HeldCancelKeys';
import { keyIdentifier, mvxvestFor } from 'multisig/vesting';
import { SAFE } from '../../display/fixtures';

const pin = mvxvestFor('devnet')!;
const HELD = 1000;

const mockReads: {
  keys: { identifier: string; nonce: number; collection: string }[];
  asked: number;
  queued: number;
  mostQueued: number;
  delay: number;
} = { keys: [], asked: 0, queued: 0, mostQueued: 0, delay: 1 };

beforeEach(() => {
  mockReads.keys = Array.from({ length: HELD }, (_, at) => ({
    identifier: keyIdentifier(pin.cancelKey, at + 1),
    nonce: at + 1,
    collection: pin.cancelKey
  }));
  mockReads.asked = 0;
  mockReads.queued = 0;
  mockReads.mostQueued = 0;
  mockReads.delay = 1;
});

const pause = (ms: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

const renderHoldings = () =>
  render(
    <ul>
      <HeldCancelKeys safe={SAFE} nftCount={HELD} />
    </ul>
  );

describe('F-153515b06a: a flood of cancel keys does not fill the read queue', () => {
  it('control: the holdings count every key the safe holds', async () => {
    renderHoldings();
    const line = await screen.findByText(
      /mvxvest cancel keys: \d+/,
      {},
      { timeout: 10000 }
    );
    expect(line.textContent).toContain(`mvxvest cancel keys: ${HELD}`);
  });

  it('a visit reads the vestings of at most 20 keys without being asked', async () => {
    renderHoldings();
    await screen.findByText(/mvxvest cancel keys:/, {}, { timeout: 10000 });
    await pause(300);
    expect(mockReads.asked).toBeGreaterThan(0);
    expect(mockReads.asked).toBeLessThanOrEqual(20);
  });

  it('never more than three of its views wait in the queue at once', async () => {
    renderHoldings();
    await screen.findByText(/mvxvest cancel keys:/, {}, { timeout: 10000 });
    await pause(300);
    expect(mockReads.mostQueued).toBeGreaterThan(0);
    expect(mockReads.mostQueued).toBeLessThanOrEqual(3);
  });

  it('a closed page stops asking', async () => {
    mockReads.delay = 20;
    const { unmount } = renderHoldings();
    await pause(50);
    unmount();
    const atClose = mockReads.asked;
    await pause(500);
    expect(mockReads.asked).toBeLessThanOrEqual(atClose + 3);
  });

  it('the other keys are read when asked, a few at a time', async () => {
    renderHoldings();
    await screen.findByText(/mvxvest cancel keys:/, {}, { timeout: 10000 });
    await pause(300);
    const first = mockReads.asked;
    fireEvent.click(await screen.findByRole('button', { name: /more keys/ }));
    await pause(300);
    expect(mockReads.asked).toBeGreaterThan(first);
    expect(mockReads.asked).toBeLessThanOrEqual(first + 20);
  });
});
