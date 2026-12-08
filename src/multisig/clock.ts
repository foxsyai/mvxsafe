// The time that decides what vests at creation is the block's that carries
// the action out, not this computer's. A computer whose clock is behind (a
// wrong time zone, a clock never set) showed a tranche that had passed on the
// network as one still to come, with Sign live (audit of 8 Dec 2026,
// VEST-04). So the vestings are judged on the later of the two clocks: this
// computer's or the network's as its latest block gives it.

import { apiFresh } from './network';

// Read again at most once a minute, unless this computer's clock was set or
// it slept meanwhile: then at the next chance.
const READ_GAP_MS = 60000;
const JUMP_MS = 2000;
// Believed up to a day ahead: a wrong time zone is at most fourteen hours. An
// answer further ahead is not taken on the API's word, since a clock pushed
// that far would hide that a schedule ends more than 30 years ahead.
const MOST_AHEAD = 86400;

// A clock nobody sets, which a change of this computer's time leaves alone.
const steady = () =>
  typeof performance !== 'undefined' ? performance.now() : Date.now();

// The latest block's time and when it was read on both clocks.
let anchor: { stamp: number; steady: number; wall: number } | null = null;
let reading: Promise<void> | null = null;

const readRecently = () => {
  if (!anchor) return false;
  const passed = steady() - anchor.steady;
  return (
    passed < READ_GAP_MS &&
    Math.abs(Date.now() - anchor.wall - passed) < JUMP_MS
  );
};

/** The second it is now: this computer's or the network's when that is later. */
export const nowSeconds = () => {
  const local = Math.floor(Date.now() / 1000);
  if (!anchor) return local;
  const network = anchor.stamp + Math.floor((steady() - anchor.steady) / 1000);
  const gap = network - local;
  return gap > 0 && gap <= MOST_AHEAD ? network : local;
};

/** How many seconds the network's clock is ahead of this computer's (0 when it is not). */
export const networkAhead = () => nowSeconds() - Math.floor(Date.now() / 1000);

/**
 * Reads the network's time from its latest block, at most once a minute.
 * Never throws: a clock that could not be read leaves the last one known.
 */
export const readNetworkClock = (): Promise<void> => {
  if (reading) return reading;
  if (readRecently()) return Promise.resolve();
  reading = (async () => {
    try {
      const blocks = await apiFresh<{ timestamp?: number }[]>(
        '/blocks?size=1&fields=timestamp'
      );
      const stamp = Number(blocks?.[0]?.timestamp);
      if (Number.isSafeInteger(stamp) && stamp > 0)
        anchor = { stamp, steady: steady(), wall: Date.now() };
    } catch {
      // Unread: the last clock known stands.
    } finally {
      reading = null;
    }
  })();
  return reading;
};

/** For tests: forget what was read. */
export const resetNetworkClock = () => {
  anchor = null;
  reading = null;
};
