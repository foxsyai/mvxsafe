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
const JUMP_MS = 5000;
// Believed up to a day ahead: a wrong time zone is at most fourteen hours. An
// answer further ahead is not taken on the API's word, since a clock pushed
// that far would hide that a schedule ends more than 30 years ahead. Clocks
// further apart than that, either way, are said in red (review of PR #48).
const MOST_AHEAD = 86400;

// A clock nobody sets, which a change of this computer's time leaves alone.
const steady = () =>
  typeof performance !== 'undefined' ? performance.now() : Date.now();

type Mark = { stamp: number; steady: number; wall: number };
// The latest block's time and when it was read on both clocks.
let anchor: Mark | null = null;
// The latest block time another answer gave (mvxvest's figures of a vesting),
// carried on the same way: a read of the API's latest block, which can lag
// the node that answered, does not take the clock below it (review of PR #50).
let noted: Mark | null = null;
// The last read failed and no clock that can be trusted is known.
let failed = false;
let reading: Promise<void> | null = null;

const localSeconds = () => Math.floor(Date.now() / 1000);

const markNow = (stamp: number): Mark => ({
  stamp,
  steady: steady(),
  wall: Date.now()
});
const carried = (mark: Mark) =>
  mark.stamp + Math.floor((steady() - mark.steady) / 1000);
const moved = (mark: Mark) =>
  Math.abs(Date.now() - mark.wall - (steady() - mark.steady)) >= JUMP_MS;

/** The network's second now, carried on from its block (null when unknown). */
const networkSeconds = () => (anchor ? carried(anchor) : null);

/**
 * True when this computer's clock and the steady one have parted since the
 * network's was read: the computer slept (where the steady clock stands still
 * meanwhile) or its time was set. The network's second carried on from the
 * block is then not to be trusted until it has been read again (review of PR
 * #48).
 */
export const clockJumped = () => (anchor ? moved(anchor) : false);

const readRecently = () =>
  anchor !== null && steady() - anchor.steady < READ_GAP_MS && !clockJumped();

/** The second it is now: this computer's or the network's when that is later. */
export const nowSeconds = () => {
  const local = localSeconds();
  const network = networkSeconds();
  if (network === null) return local;
  const gap = network - local;
  return gap > 0 && gap <= MOST_AHEAD ? network : local;
};

/** How many seconds the network's clock is ahead of this computer's (0 when it is not). */
export const networkAhead = () => nowSeconds() - localSeconds();

/**
 * The network's second now when it is known and within a day of this
 * computer's, this computer's otherwise. What a cancel pays back is judged on
 * it: a cancel has no cautious side, so the later of the two clocks will not
 * do. Too late a second says more stays the beneficiary's than mvxvest leaves
 * them (review of PR #50).
 */
export const networkNow = () => {
  const local = localSeconds();
  const network = networkSeconds();
  return network !== null && Math.abs(network - local) <= MOST_AHEAD
    ? network
    : local;
};

/** How many seconds this computer's clock is ahead of the network's (0 when it is not). */
export const networkBehind = () => Math.max(0, localSeconds() - networkNow());

/**
 * A block's time the network gave with another answer, such as mvxvest's
 * figures of a vesting. The chain's time never goes back: a later one moves
 * the network's clock forward (the API's latest block can lag the node that
 * answered) and one stands for it when it could not be read. Later reads of
 * the API's latest block do not take the clock below it. Only once a read of
 * the clock was tried (review of PR #50).
 */
export const noteNetworkTime = (stamp: number) => {
  if (!Number.isSafeInteger(stamp) || stamp <= 0) return;
  if (!anchor && !failed) return;
  if (!noted || moved(noted) || stamp > carried(noted)) noted = markNow(stamp);
  const network = networkSeconds();
  if (network !== null && !clockJumped() && stamp <= network) return;
  anchor = markNow(stamp);
  failed = false;
};

/**
 * What cannot be said of the clock: 'apart' when the network's and this
 * computer's differ by more than a day either way, 'unread' when the
 * network's could not be read, '' when the second can be trusted.
 */
export const clockDoubt = (): '' | 'unread' | 'apart' => {
  const network = networkSeconds();
  if (network !== null && Math.abs(network - localSeconds()) > MOST_AHEAD)
    return 'apart';
  return network === null && failed ? 'unread' : '';
};

/**
 * Reads the network's time from its latest block, at most once a minute.
 * Never throws: a clock that could not be read leaves the last one known,
 * unless this computer's clock has moved since, which leaves none.
 */
export const readNetworkClock = (): Promise<void> => {
  if (reading) return reading;
  if (readRecently()) return Promise.resolve();
  reading = (async () => {
    let stamp = NaN;
    try {
      const blocks = await apiFresh<{ timestamp?: number }[]>(
        '/blocks?size=1&fields=timestamp'
      );
      stamp = Number(blocks?.[0]?.timestamp);
    } catch {
      // Unread: said below.
    }
    if (Number.isSafeInteger(stamp) && stamp > 0) {
      // Not below a block time mvxvest gave, unless this computer's clock
      // moved since (review of PR #50).
      const least = noted && !moved(noted) ? carried(noted) : 0;
      anchor = markNow(Math.max(stamp, least));
      failed = false;
    } else if (!anchor || clockJumped()) {
      anchor = null;
      failed = true;
    }
    reading = null;
  })();
  return reading;
};

/** For tests: forget what was read. */
export const resetNetworkClock = () => {
  anchor = null;
  noted = null;
  failed = false;
  reading = null;
};
