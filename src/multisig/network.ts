// Everything this app knows about the chain. There is no backend: the browser
// reads the public MultiversX API directly, so two rules shape this file.
//
// 1. The API allows about two requests per second per IP, and that IP is the
//    visitor's own. A safe page needs a dozen reads, so requests go through a
//    small queue with a cache rather than firing at once.
// 2. Reads are cheap but not free. Anything already fetched in the last minute
//    is reused, which makes moving between the list and a safe feel instant.

import { ApiNetworkProvider } from '@multiversx/sdk-core';
import { environment } from 'config';

const API_BY_NETWORK: Record<string, string> = {
  mainnet: 'https://api.multiversx.com',
  devnet: 'https://devnet-api.multiversx.com',
  testnet: 'https://testnet-api.multiversx.com'
};

// The nodes' own view, through the public gateway: what a transaction did is
// known here the moment it is done, while the API's index has lagged minutes
// behind (devnet, 6 Nov 2026).
const GATEWAY_BY_NETWORK: Record<string, string> = {
  mainnet: 'https://gateway.multiversx.com',
  devnet: 'https://devnet-gateway.multiversx.com',
  testnet: 'https://testnet-gateway.multiversx.com'
};

const CHAIN_ID_BY_NETWORK: Record<string, string> = {
  mainnet: '1',
  devnet: 'D',
  testnet: 'T'
};

export const networkName = String(environment);
export const apiUrl = API_BY_NETWORK[networkName] ?? API_BY_NETWORK.mainnet;
export const gatewayUrl =
  GATEWAY_BY_NETWORK[networkName] ?? GATEWAY_BY_NETWORK.mainnet;
export const chainId = CHAIN_ID_BY_NETWORK[networkName] ?? '1';
export const explorerUrl =
  networkName === 'mainnet'
    ? 'https://explorer.multiversx.com'
    : `https://${networkName}-explorer.multiversx.com`;

// The node's codes (vm-common-go, ReturnCode) for a view the contract refused
// or has not got. Its other codes and the gateway's own are judged by their
// words as before: "contract not found", for one, is also what a node a few
// seconds behind says of a safe just created.
const CONTRACT_ANSWERS = new Set([
  'function not found',
  'wrong signature for function',
  'user error',
  'execution failed'
]);

/**
 * The API provider, whose refused views keep the node's code as `returnCode`.
 * The API answers them with HTTP 400 and { code, message }; the SDK passes on
 * the message alone, which the contract writes, so what the refusal meant was
 * guessed from words a hostile contract chooses (22 Dec 2026).
 */
class ViewProvider extends ApiNetworkProvider {
  async queryContract(
    query: Parameters<ApiNetworkProvider['queryContract']>[0]
  ) {
    let code: unknown;
    // This query's own view of the provider: several run side by side.
    const asked: ViewProvider = Object.create(this);
    asked.doPostGeneric = async (resourceUrl, payload) => {
      try {
        return await super.doPostGeneric(resourceUrl, payload);
      } catch (error) {
        code = (error as any)?.inner?.response?.data?.code;
        throw error;
      }
    };
    try {
      return await super.queryContract.call(asked, query);
    } catch (error) {
      if (CONTRACT_ANSWERS.has(code as string))
        Object.assign(error as Error, { returnCode: code });
      throw error;
    }
  }
}

/**
 * True when the contract itself answered: a refusal with the node's code, an
 * answer that does not decode (viewController.ts) or a call refused in its
 * trial (trialAsSafe). Its words are its own and say nothing of the network.
 */
const contractAnswered = (error: unknown): boolean =>
  (error as any)?.answered === true ||
  CONTRACT_ANSWERS.has((error as any)?.returnCode);

export const networkProvider = new ViewProvider(apiUrl, {
  clientName: 'mvxsafe.io',
  timeout: 15000
});

// --- the queue, the pacing and the cache -------------------------------------
//
// The public API allows about two requests a second from one visitor and
// answers 429 beyond that. Firing a burst and ignoring the refusals left cards
// stuck on "..." and the browser retrying nothing. So: a token bucket paces the
// calls, refusals are retried with a growing wait, and answers are remembered.

// Two minutes: a transaction sent from this app forgets its own safe at once
// (forget), so the cache only delays what other signers do elsewhere, and
// Refresh reads everything again.
const CACHE_MS = 120_000;
// The documentation asks for two requests a second per visitor. Short bursts
// are tolerated (20 calls in 0.3 s, measured), so a page may start with a
// burst of eight; after that the pace is four a second, three at a time. At
// eight a second, sustained use during the mainnet test of 7 Oct 2026 tripped
// the API's rate limit (Cloudflare 1015) again and again.
const RATE_PER_SECOND = 4;
const BURST = 8;
const MAX_IN_FLIGHT = 3;
const MAX_ATTEMPTS = 4;

interface CacheEntry {
  at: number;
  value: unknown;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<unknown>>();
const queue: (() => void)[] = [];
let running = 0;
let tokens = BURST;

// The pace, the pauses and the cache run on a clock that only moves forward.
// The wall clock can be set back, by the visitor or by a time sync, and a
// step back of ten minutes stalled every read for ten minutes (web audit
// BRW-11, 21 Oct 2026).
const monotonic = () =>
  typeof performance !== 'undefined' ? performance.now() : Date.now();
let lastRefill = monotonic();

const refill = () => {
  const now = monotonic();
  tokens = Math.min(
    BURST,
    tokens + (Math.max(0, now - lastRefill) / 1000) * RATE_PER_SECOND
  );
  lastRefill = now;
};

// One timer at most, and only to wait for the pace or a pause: waiting for a
// free slot needs none, since every finishing request pumps again. Polling
// every 250 ms while requests were stuck was wasted work.
let pumpTimer: ReturnType<typeof setTimeout> | undefined;
const pumpIn = (ms: number) => {
  if (pumpTimer) return;
  pumpTimer = setTimeout(
    () => {
      pumpTimer = undefined;
      pump();
    },
    Math.max(0, ms)
  );
};

const pump = () => {
  const wait = pausedUntil - monotonic();
  if (wait > 0) {
    pumpIn(wait);
    return;
  }
  refill();
  while (queue.length > 0 && running < MAX_IN_FLIGHT && tokens >= 1) {
    tokens -= 1;
    running++;
    (queue.shift() as () => void)();
  }
  if (queue.length > 0 && running < MAX_IN_FLIGHT) {
    pumpIn(Math.ceil(((1 - tokens) / RATE_PER_SECOND) * 1000));
  }
};

const schedule = <T>(work: () => Promise<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    queue.push(() => {
      work()
        .then(resolve)
        .catch(reject)
        .finally(() => {
          running--;
          pump();
        });
    });
    pump();
  });

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

/** A failed API read that knows whether asking again could help. */
class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number | undefined,
    readonly retryable: boolean
  ) {
    super(message);
  }
}

/**
 * True for the answers that mean "ask again later" rather than "no". An API
 * read decides on its HTTP status: the old text search also matched "502"
 * inside an address in the request path, and missed Chrome's "Failed to
 * fetch" (web audit WEB-10, 7 Oct 2026). Contract queries come back from the
 * SDK as text, so for those the numbers are matched as whole words only, and
 * never in the words of a contract that refused (22 Dec 2026).
 */
const worthRetrying = (error: any) => {
  if (error instanceof ApiError) return error.retryable;
  // The contract answered: asking again brings the same. Only a run cut short
  // is the node's doing, and its words are the node's too.
  if (contractAnswered(error) && error.returnCode !== 'execution failed')
    return false;
  const text = String(error?.message ?? error ?? '');
  return /\b(429|502|503|504)\b|Too Many Requests|timeout|timed out|Network|Failed to fetch/i.test(
    text
  );
};

/**
 * A refusal, a timeout or a dropped connection, as opposed to an answer from
 * the contract itself. Anything that is not clearly the contract saying no is
 * treated as temporary: a slow API used to make a safe read as "not a
 * multisig" (7 Oct 2026, when one answer took 18 seconds).
 */
export const isTransient = (error: unknown) =>
  !contractAnswered(error) &&
  !/function not found|invalid function|execution failed|user error|wrong number of arguments/i.test(
    String((error as any)?.message ?? error ?? '')
  );

const isRateLimit = (error: any) =>
  !contractAnswered(error) &&
  ((error instanceof ApiError && error.status === 429) ||
    /\b429\b|Too Many Requests|1015/i.test(
      String(error?.message ?? error ?? '')
    ));

// When the API says "too many", the whole queue waits, instead of every
// request retrying on its own and keeping the limit tripped (7 Oct 2026).
let pausedUntil = 0;

const REQUEST_TIMEOUT_MS = 15_000;

/**
 * fetch and `read` its answer, settled within REQUEST_TIMEOUT_MS whatever the
 * connection does. A stalled connection used to hold one of the six request
 * slots for ever, and six of them stopped every read in the app until a reload
 * (WEB-06). The body is read inside the same time: headers that arrive and a
 * body that never does held a slot for ever too (web audit BRW-03, 21 Oct
 * 2026). The race settles even when the request ignores the abort.
 */
const fetchWithTimeout = <T>(
  url: string,
  read: (response: Response) => Promise<T>
): Promise<T> => {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(
        new ApiError(
          `${url} timed out after ${REQUEST_TIMEOUT_MS / 1000} s`,
          undefined,
          true
        )
      );
    }, REQUEST_TIMEOUT_MS);
  });
  return Promise.race([
    fetch(url, { signal: controller.signal }).then(read),
    timeout
  ]).finally(() => clearTimeout(timer));
};

// Bumped by clearCache and forget: an answer that was asked for before a
// Refresh, or before a transaction landed, must not be written over what was
// read after it (WEB-11).
let generation = 0;
let clearedIn = 0;
const forgottenIn = new Map<string, number>();

/**
 * Runs `work` behind the queue and remembers its answer for a minute. Two
 * components asking for the same thing share one request rather than making two.
 */
export const cached = async <T>(
  key: string,
  work: () => Promise<T>
): Promise<T> => {
  const hit = cache.get(key);
  if (hit && monotonic() - hit.at < CACHE_MS) return hit.value as T;

  const already = inflight.get(key);
  if (already) return already as Promise<T>;

  const startedIn = generation;
  const attempt = async (): Promise<T> => {
    let lastError: unknown;
    for (let round = 0; round < MAX_ATTEMPTS; round++) {
      try {
        const value = await schedule(work);
        if (
          startedIn >= clearedIn &&
          (forgottenIn.get(key) ?? -1) <= startedIn
        ) {
          cache.set(key, { at: monotonic(), value });
        }
        return value;
      } catch (error) {
        lastError = error;
        if (!worthRetrying(error)) break;
        if (isRateLimit(error)) {
          pausedUntil = Math.max(
            pausedUntil,
            monotonic() + 2000 * Math.pow(2, round)
          );
        }
        await wait(600 * Math.pow(2, round));
      }
    }
    throw lastError;
  };

  const promise: Promise<T> = attempt().finally(() => {
    // Only its own entry: a read started after a Refresh may hold the key now.
    if (inflight.get(key) === promise) inflight.delete(key);
  });
  inflight.set(key, promise);
  return promise;
};

// A token or a collection the API does not know (404), remembered like an
// answer: the sentence of one action can name hundreds of them and each was
// asked again on every read (F-a168150fbe, 21 Dec 2026). Nothing else: a
// transaction not indexed yet or an account being created, is asked again.
const MISSING_PATH = /^\/(tokens|collections)\/[^/?]+$/;
const missing = new Map<string, { at: number; error: unknown }>();

/** Drops everything cached, so a Refresh button really refetches. */
export const clearCache = () => {
  generation++;
  clearedIn = generation;
  cache.clear();
  inflight.clear();
  missing.clear();
};

/**
 * Drops what is cached about one address only. After a transaction to one
 * safe, that safe is read again and every other one stays as fast as it was:
 * wiping everything after each transaction made a list of eight safes re-read
 * all of them several times in a row (7 Oct 2026).
 */
export const forget = (address: string) => {
  generation++;
  for (const key of [...cache.keys(), ...inflight.keys()]) {
    if (!key.includes(address)) continue;
    cache.delete(key);
    inflight.delete(key);
    forgottenIn.set(key, generation);
  }
};

/** One GET and its JSON, failing with an ApiError that says whether to ask again. */
const getJson = async <T>(base: string, path: string): Promise<T> => {
  try {
    return await fetchWithTimeout(`${base}${path}`, async (response) => {
      if (!response.ok) {
        // The gateway answers 500 for a transaction it does not hold: an
        // answer, not a failure to retry.
        const said = await Promise.resolve()
          .then(() => response.text())
          .catch(() => '');
        throw new ApiError(
          `${path} answered ${response.status}`,
          response.status,
          RETRY_STATUS.has(response.status) && !/not found/i.test(said)
        );
      }
      return (await response.json()) as T;
    });
  } catch (failure: any) {
    if (failure instanceof ApiError) throw failure;
    // The request or its body never fully arrived: worth retrying.
    throw new ApiError(
      `${path}: ${failure?.message ?? 'network error'}`,
      undefined,
      true
    );
  }
};

/**
 * A GET on the public API, queued, retried and cached for a minute by path.
 * NEVER call it inside cached(): both queue, so the outer call holds one of
 * the six slots while waiting for another, and six of those at once stop
 * every read in the app (a list of eight safes froze on 7 Oct 2026).
 */
export const api = async <T>(path: string): Promise<T> => {
  const known = missing.get(path);
  if (known && monotonic() - known.at < CACHE_MS) throw known.error;
  const startedIn = generation;
  try {
    return await cached(`api:${path}`, () => getJson<T>(apiUrl, path));
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status === 404 &&
      MISSING_PATH.test(path) &&
      startedIn >= clearedIn
    ) {
      missing.set(path, { at: monotonic(), error });
    }
    throw error;
  }
};

/**
 * The same GET, asked again rather than answered from the cache, and still
 * queued, paced and retried like every other read. For what changes from one
 * second to the next, such as a transaction's status.
 */
export const apiFresh = <T>(path: string): Promise<T> => {
  cache.delete(`api:${path}`);
  missing.delete(path);
  return api<T>(path);
};

/**
 * A GET on the network's gateway, queued, paced and retried like api(), and
 * never answered from the cache.
 */
export const gatewayFresh = <T>(path: string): Promise<T> => {
  cache.delete(`gateway:${path}`);
  return cached(`gateway:${path}`, () => getJson<T>(gatewayUrl, path));
};
