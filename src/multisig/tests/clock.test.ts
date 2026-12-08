// The clock the vestings are judged on (VEST-04, audit of 8 Dec 2026): the
// later of this computer's and the network's, as its latest block gives it.
jest.mock('multisig/network', () => ({
  apiFresh: jest.fn(async (path: string) => {
    mockAsked.push(path);
    if (mockChain.fail) throw new Error('the API did not answer');
    return [{ timestamp: mockChain.stamp }];
  })
}));
import {
  networkAhead,
  nowSeconds,
  readNetworkClock,
  resetNetworkClock
} from 'multisig/clock';

const mockAsked: string[] = [];
const mockChain = { stamp: 0, fail: false };
const LOCAL = 1_800_000_000;
const HOUR = 3600;

beforeEach(() => {
  jest.useFakeTimers({ now: LOCAL * 1000 });
  resetNetworkClock();
  mockAsked.length = 0;
  mockChain.fail = false;
});
afterEach(() => jest.useRealTimers());

describe('the clock the vestings are judged on', () => {
  it("is this computer's until the network's has been read", () => {
    expect(nowSeconds()).toBe(LOCAL);
    expect(networkAhead()).toBe(0);
  });

  it("is the network's when this computer is behind, and keeps running", async () => {
    mockChain.stamp = LOCAL + 3 * HOUR;
    await readNetworkClock();
    expect(mockAsked).toEqual(['/blocks?size=1&fields=timestamp']);
    expect(nowSeconds()).toBe(LOCAL + 3 * HOUR);
    expect(networkAhead()).toBe(3 * HOUR);
    jest.advanceTimersByTime(90 * 1000);
    expect(nowSeconds()).toBe(LOCAL + 3 * HOUR + 90);
  });

  it("is this computer's when the network's is behind it", async () => {
    mockChain.stamp = LOCAL - 6;
    await readNetworkClock();
    expect(nowSeconds()).toBe(LOCAL);
    expect(networkAhead()).toBe(0);
  });

  it('does not take more than a day ahead on the API word', async () => {
    mockChain.stamp = LOCAL + 86400 + 1;
    await readNetworkClock();
    expect(nowSeconds()).toBe(LOCAL);
    jest.advanceTimersByTime(61 * 1000);
    mockChain.stamp = LOCAL + 61 + 86400;
    await readNetworkClock();
    expect(networkAhead()).toBe(86400);
  });

  it('a read that fails leaves the last clock known, and never throws', async () => {
    mockChain.stamp = LOCAL + HOUR;
    await readNetworkClock();
    jest.advanceTimersByTime(61 * 1000);
    mockChain.fail = true;
    await expect(readNetworkClock()).resolves.toBeUndefined();
    expect(networkAhead()).toBe(HOUR);
  });

  it('is read at most once a minute, and at once when this computer is set', async () => {
    mockChain.stamp = LOCAL + HOUR;
    await readNetworkClock();
    await readNetworkClock();
    jest.advanceTimersByTime(30 * 1000);
    await readNetworkClock();
    expect(mockAsked).toHaveLength(1);
    // Someone sets this computer's clock right: the network is read again.
    jest.setSystemTime((LOCAL + HOUR + 30) * 1000);
    mockChain.stamp = LOCAL + HOUR + 30;
    await readNetworkClock();
    expect(mockAsked).toHaveLength(2);
    expect(networkAhead()).toBe(0);
    jest.advanceTimersByTime(61 * 1000);
    await readNetworkClock();
    expect(mockAsked).toHaveLength(3);
  });

  it('a set clock does not keep the old gap until the next read', async () => {
    mockChain.stamp = LOCAL + 3 * HOUR;
    await readNetworkClock();
    // Set right, with nothing read since: the network's clock still runs on
    // from its block, so the second is not pushed three hours ahead.
    jest.setSystemTime((LOCAL + 3 * HOUR) * 1000);
    expect(nowSeconds()).toBe(LOCAL + 3 * HOUR);
    expect(networkAhead()).toBe(0);
  });
});
