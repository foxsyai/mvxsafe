// A carry-out the network calls failed is not always one where nothing moved
// (FIN-TXB-07, 5 Dec 2026). The network calls a transaction failed when
// anything in its tree of results signals an error, so on devnet three kinds
// of failed performAction looked alike, the same red "failed":
//
//  - failed whole: the safe itself refused (quorum not reached, out of gas in
//    the safe). Nothing changed, and the action is as it was;
//  - refused and came back: the receiver refused the safe's call, the safe's
//    callback logged asyncCallError, what it sent came back, the action is
//    used up;
//  - delivered: the safe's callback logged asyncCallSuccess, the payment is
//    with the payee, the action is used up, and a later step of the payee's
//    own failed elsewhere. Proposing it again, as "failed" invites, pays twice.
//
// The safe says which in the same transaction: its callBack event, in the
// record's own logs or in a result's (both seen on devnet). A transfer-execute
// has no callback, so there the safe's own performAction events say its part
// ran, and the record's transfers say whether what it sent came back.

import { apiFresh } from 'multisig/network';

export type FailedPerform = 'delivered' | 'returned' | 'usedUp' | 'whole';

interface LogEvent {
  identifier?: string;
  address?: string;
  topics?: (string | null)[];
}

interface Operation {
  action?: string;
  type?: string;
  sender?: string;
  receiver?: string;
  value?: string;
  identifier?: string;
}

export interface PerformRecord {
  txHash?: string;
  status?: string;
  pendingResults?: boolean;
  logs?: { events?: LogEvent[] };
  results?: { logs?: { events?: LogEvent[] } }[];
  operations?: Operation[];
}

const textOf = (base64?: string | null) => {
  try {
    return Buffer.from(String(base64 ?? ''), 'base64').toString();
  } catch {
    return '';
  }
};

const amountOf = (value?: string) => {
  try {
    const amount = BigInt(String(value ?? '0'));
    return amount > 0n ? amount : 0n;
  } catch {
    return 0n;
  }
};

/** What went out of the safe, and what came back to it, by asset. */
const flows = (operations: Operation[], safe: string) => {
  const out = new Map<string, bigint>();
  const back = new Map<string, bigint>();
  for (const operation of operations) {
    if (operation?.action !== 'transfer') continue;
    const amount = amountOf(operation.value);
    if (amount === 0n || operation.sender === operation.receiver) continue;
    const asset =
      operation.type === 'egld' ? 'EGLD' : String(operation.identifier ?? '');
    const side =
      operation.sender === safe
        ? out
        : operation.receiver === safe
          ? back
          : null;
    side?.set(asset, (side.get(asset) ?? 0n) + amount);
  }
  return { out, back };
};

/**
 * Which kind of failed carry-out a transaction's record shows, or undefined
 * when it shows none of them.
 */
export const kindOfFailedPerform = (
  record: PerformRecord,
  safe: string
): FailedPerform | undefined => {
  const own = record.logs?.events ?? [];
  const events = [
    ...own,
    ...(record.results ?? []).flatMap((result) => result?.logs?.events ?? [])
  ].filter((event) => event?.address === safe);
  const callBacks = events
    .filter((event) => event.identifier === 'callBack')
    .map((event) => textOf(event.topics?.[0]));
  if (callBacks.includes('asyncCallSuccess')) return 'delivered';
  if (callBacks.includes('asyncCallError')) return 'returned';
  if (events.some((event) => event.identifier === 'performAction')) {
    const { out, back } = flows(record.operations ?? [], safe);
    if (out.size === 0) return 'usedUp';
    const allBack = [...out].every(
      ([asset, amount]) => (back.get(asset) ?? 0n) >= amount
    );
    return allBack ? 'returned' : 'delivered';
  }
  const refused = own.some(
    (event) => event?.address === safe && event.identifier === 'signalError'
  );
  return refused ? 'whole' : undefined;
};

/** What the board is told after "Carrying out action N failed: reason". */
export const FAILED_PERFORM_WORDS: Record<FailedPerform, string> = {
  delivered:
    "The safe's call went through: what it sent is gone and the action is used up. Check the balances before proposing it again.",
  returned:
    'The receiver refused: what the safe sent came back and the action is used up.',
  usedUp:
    'The call failed where it ran: nothing moved out of the safe but the action is used up.',
  whole: 'Nothing changed in the safe: the action is as it was.'
};

/** The same, short, for a line of the History (FIN-TXB-08). */
export const FAILED_PERFORM_LABELS: Record<FailedPerform, string> = {
  delivered: 'failed after the call went through: what it sent is gone',
  returned: 'failed: what it sent came back, the action is used up',
  usedUp: 'failed: nothing moved, the action is used up',
  whole: 'failed: nothing changed'
};

/**
 * A failed carry-out the History did not look up, past its lookups of one
 * read: it may have paid (F-551b86abaa, 21 Dec 2026).
 */
export const NOT_LOOKED_UP = {
  label: 'failed, not looked up: what it sent may be gone',
  words:
    'mvxsafe did not look up what this carry-out did before it failed: what it sent may be gone and the action used up. Check the balances and the explorer before proposing it again.'
};

/**
 * The kind of a failed carry-out, from the API's record of it. Not ready
 * while the record is missing, not yet final, or still waiting for results:
 * what the safe sent may still be on its way back.
 */
export const readFailedPerform = async (
  hash: string,
  safe: string,
  reader: <T>(path: string) => Promise<T> = apiFresh
): Promise<{ ready: boolean; kind?: FailedPerform }> => {
  try {
    const record = await reader<PerformRecord>(`/transactions/${hash}`);
    if (
      record?.txHash !== hash ||
      record.status !== 'fail' ||
      record.pendingResults
    ) {
      return { ready: false };
    }
    return { ready: true, kind: kindOfFailedPerform(record, safe) };
  } catch {
    return { ready: false };
  }
};

/** Is this stored transaction a carry-out (its data begins "performAction@")? */
export const isPerform = (data?: string) =>
  textOf(data).startsWith('performAction@');
