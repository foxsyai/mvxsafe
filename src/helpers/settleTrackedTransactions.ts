// sdk-dapp shows a toast for every transaction sent from here and settles it
// from its own reads of /transactions?hashes=: every 9 s, or every second while
// its websocket is down. Those reads bypass mvxsafe's paced queue, and two of
// its ways out are wrong (the stuck toast of 14 Oct 2026, left open by the
// audit of 21 Oct). A refused read (429) is only logged, so a run of them keeps
// the toast spinning for as long as it lasts. And 31 reads that miss the hash
// mark the session timed out for good, even when the transaction succeeds a
// moment later.
//
// So mvxsafe looks too, through its own queue: a session sdk-dapp has not
// settled within FIRST_LOOK_MS, or one it gave up on, is read from the nodes
// (the gateway's process-status, as sdk-core reads it) and then from the API's
// record, and the network's answer goes into sdk-dapp's store, which is what
// the toast shows. The API alone is not enough: on devnet its index still
// called a transaction pending minutes after the nodes had run it (6 Nov 2026).

import {
  addTransactionToast,
  createTransactionsSession,
  getCallbacks,
  getStore,
  getToastDuration,
  registerCallbacks,
  setAccountNonce,
  updateSessionStatus,
  updateTransactionStatus
} from 'lib/sdkDapp/sdkDapp.helpers';
import {
  SessionTransactionType,
  SignedTransactionType,
  TransactionBatchStatusesEnum,
  TransactionsDisplayInfoType,
  TransactionServerStatusesEnum
} from 'lib/sdkDapp/sdkDapp.types';
import {
  FAILED_PERFORM_WORDS,
  isPerform,
  readFailedPerform
} from 'multisig/failedPerform';
import { apiFresh, gatewayFresh } from 'multisig/network';

/** A healthy session settles well within this, and is left to sdk-dapp until then. */
export const FIRST_LOOK_MS = 20_000;
export const LOOK_EVERY_MS = 10_000;
/** A session opened here is looked at this often in its first minute. */
export const QUICK_LOOK_MS = 3_000;
const QUICK_FOR_MS = 60_000;
/**
 * A session the nodes and the API have never known after this is shown as
 * timed out, as sdk-dapp's tracker showed it after its misses, and is still
 * looked at: it comes back if the network turns out to hold it.
 */
export const UNHEARD_MS = 2 * 60_000;
/**
 * A failed carry-out is held back for at most this many looks, until the API's
 * record says which kind of failure it was (FIN-TXB-07).
 */
export const WORD_LOOKS = 4;
/** After this, a session the network gives no final answer for is let go. */
export const GIVE_UP_MS = 10 * 60_000;
/** Older sessions, by the time in their id, are history restored from storage. */
export const SESSION_MAX_AGE_MS = 60 * 60_000;
const TICK_MS = 2_000;

const { sent, timedOut, success, fail } = TransactionBatchStatusesEnum;
// Shown as processing by the toast, and ignored by sdk-dapp's tracker, which
// only follows sessions marked "sent". Only mvxsafe gives a session this status.
const PROCESSING =
  TransactionServerStatusesEnum.pending as unknown as TransactionBatchStatusesEnum;

export interface NetworkAnswer {
  status: 'success' | 'fail' | 'invalid' | 'pending';
  returnMessage?: string;
}

const ANSWERS = new Set(['success', 'fail', 'invalid', 'pending']);
const FINAL = new Set(['success', 'fail', 'invalid']);
const HASH = /^[0-9a-f]{64}$/;

/** Hex as text, or '' when it is not readable text. */
const textOfHex = (hex: string) => {
  try {
    const said = new TextDecoder('utf-8', { fatal: true }).decode(
      Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16))
    );
    return /[\p{Cc}\p{Cf}\uFFFD]/u.test(said) ? '' : said.trim();
  } catch {
    return '';
  }
};

/** The most of a contract's words a toast's title carries. */
const REASON_MAX = 200;

/**
 * A reason as the toast may show it: a called contract chooses these words,
 * so no control or format character (U+202E turns the text after it around)
 * and at most REASON_MAX characters, whichever path it came by
 * (F-fe2bfa5e53, 21 Dec 2026). Undefined when nothing is left.
 */
const shownReason = (said?: string) => {
  const clean = String(said ?? '')
    .replace(/[\p{Cc}\p{Cf}\uFFFD]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, REASON_MAX)
    .trim();
  return clean || undefined;
};

/**
 * What the nodes' reason says went wrong, or undefined. Its lines read
 * "runtime.go:893 [what went wrong] [the function]", and the last line that
 * has brackets holds the cause in its first: "[not enough gas] [performAction]"
 * is "not enough gas", and the function, which a called contract may name, is
 * never the reason. The other shape is a return code and the message behind
 * it in hex, "…@04@<hex>@…": the message, never the hex (FIN-TXB-03, 5 Dec
 * 2026).
 */
const reasonOf = (reason?: string) => {
  const text = String(reason ?? '');
  const lines = text.split('\n').filter((line) => /\[[^\]]+\]/.test(line));
  if (lines.length) {
    const first = lines[lines.length - 1].match(/\[([^\]]+)\]/)?.[1] ?? '';
    return shownReason(first);
  }
  for (const [, hex] of text.matchAll(
    /@0[0-9a-c]@((?:[0-9a-f]{2})+)(?=@|$)/gi
  )) {
    const said = shownReason(textOfHex(hex));
    if (said) return said;
  }
  return undefined;
};

const fromNodes = async (hash: string): Promise<NetworkAnswer | null> => {
  try {
    const answer = await gatewayFresh<{
      code?: string;
      data?: { status?: string; reason?: string };
    }>(`/transaction/${hash}/process-status`);
    const status = String(answer?.data?.status);
    if (answer?.code !== 'successful' || !ANSWERS.has(status)) return null;
    const returnMessage =
      status === 'success' ? undefined : reasonOf(answer.data?.reason);
    return {
      status: status as NetworkAnswer['status'],
      ...(returnMessage ? { returnMessage } : {})
    };
  } catch {
    return null;
  }
};

const fromIndex = async (hash: string): Promise<NetworkAnswer | null> => {
  try {
    const answer = await apiFresh<{
      txHash?: string;
      status?: string;
      results?: { returnMessage?: string }[];
      pendingResults?: boolean;
    }>(`/transactions/${hash}?fields=txHash,status,results,pendingResults`);
    if (answer?.txHash !== hash || !ANSWERS.has(String(answer.status))) {
      return null;
    }
    // A call to a contract in another shard may still be on its way, and can
    // still fail there (review of PR #29).
    if (answer.status === 'success' && answer.pendingResults) {
      return { status: 'pending' };
    }
    const said = (answer.results ?? []).find(
      (result) => result?.returnMessage
    )?.returnMessage;
    const returnMessage = shownReason(said);
    return {
      status: answer.status as NetworkAnswer['status'],
      ...(returnMessage ? { returnMessage } : {})
    };
  } catch {
    return null;
  }
};

/**
 * What the network says about one transaction: the nodes' answer, pending or
 * final, which the API never overrules (review of PR #29); the API's only when
 * the nodes give none; null when neither does (not found yet, or refused after
 * the retries).
 */
export const readTransaction = async (
  hash: string
): Promise<NetworkAnswer | null> => {
  if (!HASH.test(hash)) return null;
  return (await fromNodes(hash)) ?? (await fromIndex(hash));
};

interface Watch {
  firstSeen: number;
  nextLook: number;
  looking: boolean;
  done: boolean;
  sawTimedOut: boolean;
  errorMessage?: string;
  /** The nodes or the API knew at least one of its transactions. */
  heard?: boolean;
  /** Opened here at send, so looked at quickly at first. */
  quick?: boolean;
  /** Its outcome, known and held back until it can be said what it means. */
  outcome?: TransactionBatchStatusesEnum;
  wordLooks?: number;
}

const monotonic = () =>
  typeof performance !== 'undefined' ? performance.now() : Date.now();

const isOpen = (status: string) =>
  status === sent || status === timedOut || status === PROCESSING;

const unsettled = (session?: SessionTransactionType) =>
  (session?.transactions ?? []).filter(
    ({ hash, status }) => HASH.test(String(hash)) && !FINAL.has(String(status))
  );

/** The session's result once every transaction in it has one, else null. */
const outcomeOf = (session: SessionTransactionType) => {
  const statuses = session.transactions.map(({ status }) => String(status));
  if (statuses.length === 0 || !statuses.every((status) => FINAL.has(status))) {
    return null;
  }
  return statuses.every((status) => status === 'success') ? success : fail;
};

/** A failed carry-out whose record is still looked for after it settled. */
interface LateWords {
  hash: string;
  safe: string;
  /** The app's own words for the failure, before the settler wrote its title. */
  own?: string;
  errorMessage?: string;
  since: number;
  nextLook: number;
  looking: boolean;
}

/**
 * A failed session's title. The app's own words lead, and the network's
 * reason follows: a called contract's words never stand alone as the title
 * (FIN-TXB-03). Then what a failed carry-out means for the safe (FIN-TXB-07).
 */
const titleOf = (own?: string, errorMessage?: string, meaning?: string) => {
  const reason = errorMessage && own ? `${own}: ${errorMessage}` : errorMessage;
  const lead = String(reason ?? own ?? '').replace(/\.+$/, '');
  return meaning ? [lead, meaning].filter(Boolean).join('. ') : reason;
};

export const createSettler = ({
  read = readTransaction,
  failedPerform = readFailedPerform,
  now = monotonic,
  wallNow = () => Date.now(),
  soon = (run: () => void) => {
    setTimeout(run, 0);
  }
}: {
  read?: (hash: string) => Promise<NetworkAnswer | null>;
  failedPerform?: typeof readFailedPerform;
  now?: () => number;
  wallNow?: () => number;
  soon?: (run: () => void) => void;
} = {}) => {
  const store = getStore();
  const sessions = (): Record<string, SessionTransactionType> =>
    store.getState().transactions ?? {};
  const watches = new Map<string, Watch>();
  // The status mvxsafe gave each session it settled or took back.
  const written = new Map<string, TransactionBatchStatusesEnum>();
  // A failed carry-out settled before its record said what it did: the record
  // is still looked for, and the toast is told when it comes (F-7a27aa6182).
  const late = new Map<string, LateWords>();

  const write = (sessionId: string, status: TransactionBatchStatusesEnum) => {
    written.set(sessionId, status);
    updateSessionStatus({ sessionId, status });
  };

  // A finished toast closes itself after five seconds: one that said "timed
  // out" may be gone by now, and the answer that corrects it is shown again.
  const showAgain = (sessionId: string) => {
    const shown = store
      .getState()
      .toasts?.transactionToasts?.some(({ toastId }) => toastId === sessionId);
    if (!shown) addTransactionToast({ toastId: sessionId, totalDuration: 0 });
  };

  const settle = async (
    sessionId: string,
    outcome: TransactionBatchStatusesEnum,
    before: string,
    errorMessage?: string,
    meaning?: string
  ) => {
    written.set(sessionId, outcome);
    const own = sessions()[sessionId]?.transactionsDisplayInfo?.errorMessage;
    const title = titleOf(own, errorMessage, meaning);
    updateSessionStatus({
      sessionId,
      status: outcome,
      ...(outcome === fail && title ? { errorMessage: title } : {})
    });
    if (before !== sent) showAgain(sessionId);
    // What sdk-dapp runs when it settles a session: here, the pages' re-read.
    const callbacks = getCallbacks(sessionId);
    try {
      await (outcome === success ? callbacks?.onSuccess : callbacks?.onFail)?.(
        sessionId
      );
    } catch {
      // The pages also re-read on their own clock.
    }
  };

  /**
   * A session asked about until the settler gave up, which neither the nodes
   * nor the API ever knew: its nonce is free again. sdk-dapp signs at one more
   * than the highest nonce of any session it holds, or its stored nonce, or
   * the chain's, whichever is highest, so one lost transaction left every
   * later one from this tab signed ahead of the chain, waiting in the pool to
   * run when anything filled the gap (FIN-TXB-04, 5 Dec 2026). Its nonces are
   * taken out of the session and the stored nonce goes back to the first of
   * them: the chain's nonce and every other session still count.
   */
  const letGoOfNonces = (sessionId: string) => {
    const session = sessions()[sessionId];
    const nonces = (session?.transactions ?? [])
      .map(({ nonce }) => Number(nonce))
      .filter((nonce) => Number.isSafeInteger(nonce) && nonce > 0);
    if (!session || nonces.length === 0) return;
    for (const transaction of session.transactions) {
      updateTransactionStatus({
        sessionId,
        transaction: { ...transaction, nonce: 0 }
      });
    }
    setAccountNonce(Math.min(...nonces));
  };

  /**
   * What a failed carry-out in the session means for the safe, once the API's
   * record says; not ready while it does not.
   */
  const meaningOf = async (session?: SessionTransactionType) => {
    const perform = session?.transactions.find(
      ({ status, data }) => String(status) === 'fail' && isPerform(data)
    );
    if (!perform?.hash) return { ready: true };
    const hash = String(perform.hash);
    const safe = String(perform.receiver);
    const { ready, kind } = await failedPerform(hash, safe);
    return {
      ready,
      words: kind ? FAILED_PERFORM_WORDS[kind] : undefined,
      perform: { hash, safe }
    };
  };

  /** `last`: the final look at a session taken back to processing. */
  const look = async (sessionId: string, watch: Watch, last = false) => {
    watch.looking = true;
    try {
      const asked = unsettled(sessions()[sessionId]);
      const answers = await Promise.all(asked.map(({ hash }) => read(hash)));
      if (answers.some((answer) => answer !== null)) watch.heard = true;
      const session = sessions()[sessionId];
      const before = String(session?.status ?? '');
      // Cleared, or settled by sdk-dapp meanwhile: its answer stands.
      if (!session || !isOpen(before)) {
        watch.done = true;
        return;
      }
      for (const [at, transaction] of asked.entries()) {
        const answer = answers[at];
        if (!answer || !FINAL.has(answer.status)) continue;
        if (answer.status !== 'success' && answer.returnMessage) {
          watch.errorMessage ??= answer.returnMessage;
        }
        updateTransactionStatus({
          sessionId,
          transaction: {
            ...transaction,
            status: answer.status as TransactionServerStatusesEnum,
            inTransit: false
          }
        });
      }
      const outcome = watch.outcome ?? outcomeOf(sessions()[sessionId]);
      if (outcome) {
        const meaning =
          outcome === fail
            ? await meaningOf(sessions()[sessionId])
            : { ready: true };
        watch.wordLooks = (watch.wordLooks ?? 0) + 1;
        if (!meaning.ready && !last && watch.wordLooks < WORD_LOOKS) {
          watch.outcome = outcome;
          return;
        }
        watch.done = true;
        if (!meaning.ready && meaning.perform) {
          late.set(sessionId, {
            ...meaning.perform,
            own: sessions()[sessionId]?.transactionsDisplayInfo?.errorMessage,
            errorMessage: watch.errorMessage,
            since: now(),
            nextLook: now() + LOOK_EVERY_MS,
            looking: false
          });
        }
        await settle(
          sessionId,
          outcome,
          before,
          watch.errorMessage,
          meaning.words
        );
        return;
      }
      if (last) {
        // Taken back to processing and never finished: as sdk-dapp had it.
        watch.done = true;
        if (before === PROCESSING) write(sessionId, timedOut);
        if (!watch.heard) letGoOfNonces(sessionId);
        return;
      }
      // sdk-dapp gave up, but the network holds the transaction and is still
      // at work on it: the toast goes back to processing.
      if (before === timedOut && answers.some((answer) => answer !== null)) {
        write(sessionId, PROCESSING);
      }
    } finally {
      watch.looking = false;
      const early = watch.quick && now() - watch.firstSeen < QUICK_FOR_MS;
      watch.nextLook = now() + (early ? QUICK_LOOK_MS : LOOK_EVERY_MS);
    }
  };

  /** The record of a failed carry-out settled without it, looked at again. */
  const lookLate = async (sessionId: string) => {
    const entry = late.get(sessionId);
    if (!entry) return;
    entry.looking = true;
    try {
      const { ready, kind } = await failedPerform(entry.hash, entry.safe);
      if (!ready) return;
      late.delete(sessionId);
      const session = sessions()[sessionId];
      if (!kind || String(session?.status) !== fail) return;
      const title = titleOf(
        entry.own,
        entry.errorMessage,
        FAILED_PERFORM_WORDS[kind]
      );
      // Its status stays failed: only the words change, and no callback runs
      // a second time.
      written.set(sessionId, fail);
      updateSessionStatus({ sessionId, status: fail, errorMessage: title });
      showAgain(sessionId);
    } finally {
      entry.looking = false;
      entry.nextLook = now() + LOOK_EVERY_MS;
    }
  };

  const tick = async () => {
    const at = now();
    const lateLooks: Promise<void>[] = [];
    for (const [sessionId, entry] of late) {
      if (!sessions()[sessionId] || at - entry.since >= GIVE_UP_MS) {
        late.delete(sessionId);
      } else if (!entry.looking && at >= entry.nextLook) {
        lateLooks.push(lookLate(sessionId));
      }
    }
    const all = sessions();
    for (const sessionId of watches.keys()) {
      if (!all[sessionId]) watches.delete(sessionId);
    }
    const looks: Promise<void>[] = [];
    for (const [sessionId, session] of Object.entries(all)) {
      const status = String(session?.status ?? '');
      const born = Number(sessionId);
      const old =
        !Number.isFinite(born) || wallNow() - born > SESSION_MAX_AGE_MS;
      if (!isOpen(status)) continue;
      // Every transaction answered: done, unless what it means is still awaited.
      if (unsettled(session).length === 0 && !watches.get(sessionId)?.outcome) {
        continue;
      }
      // An old one is history, unless mvxsafe took it back to processing:
      // sdk-dapp never follows that status, so it would spin for ever, after
      // a laptop's sleep or a reload (review of PR #29).
      if (old && status !== PROCESSING) continue;
      let watch = watches.get(sessionId);
      if (!watch) {
        watch = {
          firstSeen: at,
          nextLook: status === sent ? at + FIRST_LOOK_MS : at,
          looking: false,
          done: false,
          sawTimedOut: false,
          quick: status === PROCESSING && !old
        };
        watches.set(sessionId, watch);
      }
      if (watch.done || watch.looking) continue;
      if (status === timedOut && !watch.sawTimedOut) {
        watch.sawTimedOut = true;
        watch.nextLook = at;
      }
      if (old || at - watch.firstSeen >= GIVE_UP_MS) {
        if (status === PROCESSING) looks.push(look(sessionId, watch, true));
        else {
          watch.done = true;
          // Old: history from before this page, not a give-up of its own.
          if (!old && !watch.heard) letGoOfNonces(sessionId);
        }
        continue;
      }
      if (
        status === PROCESSING &&
        !watch.heard &&
        !watch.sawTimedOut &&
        at - watch.firstSeen >= UNHEARD_MS
      ) {
        watch.sawTimedOut = true;
        write(sessionId, timedOut);
        continue;
      }
      if (at >= watch.nextLook) looks.push(look(sessionId, watch));
    }
    await Promise.all([...looks, ...lateLooks]);
  };

  const unsubscribe = store.subscribe((state, previous) => {
    const current = state.transactions ?? {};
    const before = previous?.transactions ?? {};
    for (const [sessionId, mine] of written) {
      const session = current[sessionId];
      if (!session) {
        written.delete(sessionId);
        continue;
      }
      // A check sdk-dapp started before the network's answer came in may end
      // in its "timed out" after it.
      if (session.status === timedOut && mine !== timedOut) {
        queueMicrotask(() => {
          if (sessions()[sessionId]?.status === timedOut) {
            updateSessionStatus({ sessionId, status: mine });
          }
        });
      }
    }
    const gaveUp = Object.entries(current).some(
      ([sessionId, session]) =>
        session?.status === timedOut &&
        before[sessionId]?.status !== timedOut &&
        !written.has(sessionId)
    );
    if (gaveUp) soon(() => void tick());
  });

  return { tick, stop: unsubscribe };
};

/**
 * Opens the toast for what was just sent, for this settler alone to settle
 * (FIN-TXB-01, 5 Dec 2026). sdk-dapp's track() marks a session "sent", and its
 * tracker settles that from the API's index and nothing else, with a first
 * check the moment the session appears: an index that said "success" while a
 * call was still on its way to another shard, or "fail" for what the nodes
 * had run, was the board's last word, and the settler left it standing. A
 * session in PROCESSING is one the tracker never follows, so the nodes are
 * asked first about every transaction sent from here.
 */
export const openSettledSession = (
  transactions: SignedTransactionType[],
  {
    transactionsDisplayInfo,
    onSuccess,
    onFail
  }: {
    transactionsDisplayInfo?: TransactionsDisplayInfoType;
    onSuccess?: (sessionId: string) => Promise<void>;
    onFail?: (sessionId: string) => Promise<void>;
  }
) => {
  const sessionId = createTransactionsSession({
    transactions: transactions.map((transaction) => ({
      ...transaction,
      status: TransactionServerStatusesEnum.pending
    })),
    transactionsDisplayInfo,
    status: PROCESSING
  });
  registerCallbacks({ sessionId, onSuccess, onFail });
  addTransactionToast({
    toastId: sessionId,
    totalDuration: getToastDuration(transactions)
  });
  return sessionId;
};

/** Started once sdk-dapp's store is up; returns what stops it. */
export const settleTrackedTransactions = () => {
  const settler = createSettler();
  const timer = setInterval(() => void settler.tick(), TICK_MS);
  return () => {
    clearInterval(timer);
    settler.stop();
  };
};
