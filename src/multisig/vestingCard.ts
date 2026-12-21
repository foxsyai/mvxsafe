// What a signer needs to see under a vesting action before signing it, read
// from mvxvest and the safe at that moment: that it goes to the pinned mvxvest
// running a release mvxsafe accepts, that it pays exactly what mvxvest wants
// now (a fee changed since the proposal makes it fail), that the safe holds
// what it pays and can receive the keys, every vesting it creates, and for a
// cancel what goes to the beneficiary and what comes back to the safe. Both
// are said as of a second and worked out again from the same reads when a date
// on them passes (audit of 8 Dec 2026).

import { Address } from '@multiversx/sdk-core';
import {
  clockDoubt,
  networkAhead,
  networkBehind,
  networkNow,
  noteNetworkTime,
  nowSeconds
} from './clock';
import {
  formatUnits,
  plainOrQuoted,
  quoted,
  readTokenMeta,
  TOKEN_ID,
  visible
} from './describe';
import type { Check } from './inspect';
import { api, networkName } from './network';
import { textOf } from './text';
import { u64Of } from './u64';
import {
  cancelGasNeed,
  entryIssues,
  keyIdentifier,
  mvxvestFor,
  nextVestingChange,
  Payment,
  utcMinute,
  vestedAtCreation,
  VESTING_LIMITS,
  VestingCall,
  vestingContractProblem,
  VestingEntry,
  vestingGasNeed,
  vestingPayment
} from './vesting';
import {
  cancelOutcome,
  readVestingFacts,
  readVestingOfCancelKey,
  VestingState
} from './vestingReads';

const EGLD_IN_TRANSFERS = 'EGLD-000000';

/** What the card lists under the sentence of a vesting action. */
export type VestingDetails =
  | {
      kind: 'create';
      contract: string;
      token: string;
      decimals: number | null;
      cancelable: boolean;
      label: string;
      entries: VestingEntry[];
      /** What the action pays, in the token and in EGLD. */
      paidToken: bigint;
      paidEgld: bigint;
      /**
       * When it was read, in seconds: tranches dated at or before it are
       * listed as vesting at creation, with what can be claimed at once.
       */
      now?: number;
    }
  | {
      kind: 'cancel';
      contract: string;
      keys: {
        identifier: string;
        vesting: VestingState | null;
        decimals: number | null;
        /** mvxvest counts its vested amount otherwise than its schedule: said in red. */
        miscounted?: boolean;
      }[];
      /**
       * When it was worked out, in seconds: what each vesting has vested and
       * what a cancel then pays back are said as of it.
       */
      now?: number;
    };

export interface VestingInspection {
  checks: Check[];
  details?: VestingDetails;
  /** What carrying it out needs where mvxvest runs, before the fifth. */
  need: bigint;
  /**
   * The same checks at another second, worked out from what was read, so a
   * date that passes needs no new read (VEST-03): for a batch and, since the audit
   * of 8 Dec 2026, for a cancel.
   */
  at?: (now: number) => VestingInspection;
  /** Sign and Carry it out are held: what vests at creation cannot be said. */
  hold?: boolean;
}

const when = utcMinute;

// The token as visible() writes it: a proposer chooses its bytes, and a
// right-to-left override in it would reorder a line mvxsafe writes (audit of
// 21 Dec 2026, X-22fbcc9765).
const amountIn = (raw: bigint, token: string, decimals: number | null) =>
  decimals === null
    ? `${raw.toString()} base units of ${visible(token)}`
    : `${formatUnits(raw, decimals)} ${visible(token)}`;

const egldOf = (raw: bigint) => `${formatUnits(raw, 18)} EGLD`;

/**
 * The most mvxvest keys one card reads. mvxsafe proposes one key at a time,
 * and an action has room for hundreds: each read goes through the one paced
 * queue the page shares, and the page waits for its checks (audit of 21 Dec
 * 2026, X-2d047bf3fb, X-590f45ce28 and X-2d2a9b8e2e).
 */
const KEYS_READ_LIMIT = 10;

/**
 * What vests at creation, counted: "3 tranches", "1 tranche and 1 cliff
 * release", or with what a linear or stepped curve has released (built by
 * hand only: PTD-01, review of PR #47).
 */
export const releasesOf = (tranches: number, cliffs: number, curves = 0) => {
  const parts = [
    tranches > 0 || (cliffs === 0 && curves === 0)
      ? `${tranches} tranche${tranches === 1 ? '' : 's'}`
      : '',
    cliffs > 0 ? `${cliffs} cliff release${cliffs === 1 ? '' : 's'}` : '',
    curves > 0
      ? `what ${curves} linear or stepped schedule${curves === 1 ? ' has' : 's have'} released`
      : ''
  ].filter(Boolean);
  return parts.length > 1
    ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
    : parts[0];
};

/**
 * The vestings whose figures on a card change with the time: a batch's, or
 * the running ones a cancel stops. A vesting already cancelled stands still.
 */
const runningOf = (details?: VestingDetails): VestingEntry[] => {
  if (!details) return [];
  if (details.kind === 'create') return details.entries;
  return details.keys.flatMap(({ vesting, miscounted }) =>
    vesting && vesting.cancelledAt === 0 && !miscounted ? [vesting] : []
  );
};

/**
 * The second a card is judged on now. A batch: the later of this computer's
 * clock and the network's, since a tranche said to vest at creation too soon
 * is the cautious side (VEST-04). A cancel has no cautious side: the
 * network's, as mvxvest goes by it (review of PR #50). The page works a card
 * out again, sets its timer and checks a press on this same second.
 */
export const secondOf = (details?: VestingDetails): number =>
  details?.kind === 'cancel' ? networkNow() : nowSeconds();

/**
 * The second after a card was worked out at which what it says has vested
 * changes, or null: when it has passed, the card no longer says what is true
 * and is worked out again before anyone signs on it (PTD-03, review of PR
 * #47). A cancel card too, since the audit of 8 Dec 2026.
 */
export const nextChangeOf = (details?: VestingDetails): number | null =>
  details?.now !== undefined
    ? nextVestingChange(runningOf(details), details.now)
    : null;

// A linear share is said as of the second the card was worked out: this much
// later, it still stands for what the signer saw. On a cancel so does a
// stepped share whose steps are this short or shorter: otherwise nearly every
// press on it would be held while more vests. A batch's press costs nothing
// to hold, so there each step holds it (VEST-02, review of PR #50).
const LINEAR_DRIFT_SECONDS = 60;

/**
 * Whether what a card says has vested is no longer what would have at `now`:
 * a tranche, a cliff, a step or the end has passed since the card was worked
 * out or a linear share has grown for more than a minute. For a batch that is
 * what vests at creation; for a cancel, what stays the beneficiary's and what
 * comes back. Sign and Carry it out are held on such a card until it has been
 * worked out again, whatever the curve (VEST-02, audit of 8 Dec 2026).
 */
export const outOfDate = (
  details: VestingDetails | undefined,
  now: number
): boolean => {
  if (details?.now === undefined) return false;
  const then = details.now;
  return runningOf(details).some((entry) => {
    const said = vestedAtCreation(entry, then);
    const would = vestedAtCreation(entry, now);
    if (
      said.amount === would.amount &&
      said.tranches === would.tranches &&
      said.cliff === would.cliff
    )
      return false;
    const { schedule } = entry;
    const growing =
      (schedule.curve?.kind === 'linear' ||
        (details.kind === 'cancel' &&
          schedule.curve?.kind === 'stepped' &&
          Number(schedule.curve.interval) <= LINEAR_DRIFT_SECONDS)) &&
      said.cliff === would.cliff &&
      then >= Number(schedule.cliff) &&
      now < Number(schedule.end);
    return !(growing && now >= then && now - then <= LINEAR_DRIFT_SECONDS);
  });
};

const bad = (text: string, advisory = false): Check => ({
  tone: 'bad',
  text,
  ...(advisory ? { advisory: true } : {})
});
const ok = (text: string): Check => ({ tone: 'ok', text });
const warn = (text: string): Check => ({ tone: 'warn', text });

const spanOf = (seconds: number) =>
  seconds >= 7200
    ? `${Math.round(seconds / 3600)} hours`
    : `${Math.round(seconds / 60)} minute${Math.round(seconds / 60) === 1 ? '' : 's'}`;

/**
 * What a card says of the clock its dates are judged on. mvxvest goes by the
 * block's time. A computer that is behind is told so and the dates are judged
 * on the network's clock (VEST-04). Clocks a day apart and a network clock
 * that could not be read are said too (review of PR #48); clocks a day apart
 * hold Sign and Carry it out. Either clock can be the wrong one: the network's
 * is the latest block as the API gives it. A card judged on the network's
 * clock alone (a cancel) names a computer ahead of it too. It is held while
 * that clock is unread: it has no cautious side (review of PR #50).
 */
const clockLines = (
  what: string,
  onNetwork = false
): { checks: Check[]; hold: boolean } => {
  const doubt = clockDoubt();
  const behind = networkAhead();
  const ahead = onNetwork ? networkBehind() : 0;
  if (doubt === 'apart')
    return {
      checks: [
        bad(
          `This computer's clock and the network's differ by more than a day: ${what} cannot be said here. Check this computer's clock and set it if it is wrong, then load this page again. If it is right, the time the MultiversX API gives is off: try again later.`
        )
      ],
      hold: true
    };
  if (doubt === 'unread' && onNetwork)
    return {
      checks: [
        bad(
          `The network's clock could not be read: ${what} cannot be said here, since it is judged on the network's clock alone. Load this page again.`
        )
      ],
      hold: true
    };
  if (doubt === 'unread')
    return {
      checks: [
        warn(
          "The network's clock could not be read: the dates on this card are judged on this computer's clock alone."
        )
      ],
      hold: false
    };
  if (behind >= 60)
    return {
      checks: [
        warn(
          `This computer's clock is ${spanOf(behind)} behind the network's. The dates on this card are judged on the network's clock, which mvxvest goes by.`
        )
      ],
      hold: false
    };
  if (ahead >= 60)
    return {
      checks: [
        warn(
          `This computer's clock is ${spanOf(ahead)} ahead of the network's. The dates on this card are judged on the network's clock, which mvxvest goes by.`
        )
      ],
      hold: false
    };
  return { checks: [], hold: false };
};

/** What the call carries besides its data, from the stored action. */
export interface CallExtras {
  /** EGLD stored next to the call: never part of a vesting mvxsafe proposes. */
  egld?: bigint;
  /** The bytes the safe stores for the action, which it reads back at carry-out. */
  actionBytes?: number;
}

/** The payments as mvxvest adds them up: per token (create.rs received_payments). */
const sumsOf = (payments: Payment[]) => {
  const sums = new Map<string, bigint>();
  for (const payment of payments) {
    const key =
      payment.nonce > 0n
        ? keyIdentifier(payment.token, payment.nonce)
        : payment.token;
    sums.set(key, (sums.get(key) ?? 0n) + payment.amount);
  }
  return sums;
};

/**
 * Checks and details for a vesting action. A contract that is not the pinned
 * mvxvest is said in red and nothing more is read from it. Throws when
 * mvxvest or the safe cannot be read, which holds the card's Sign.
 */
export const inspectVesting = async (
  call: VestingCall,
  safe: string,
  readAt?: number,
  { egld = 0n, actionBytes = 0 }: CallExtras = {}
): Promise<VestingInspection> => {
  const pin = mvxvestFor(networkName);
  const checks: Check[] = [];
  // A token transfer that carries EGLD is refused by the network
  // (ErrBuiltInFunctionCalledWithValue): carried out, it fails and the
  // action is used up, with EGLD the signers were never shown (VCD-01).
  const directEgld =
    call.kind === 'create' &&
    call.payments.some((paid) => paid.token === 'EGLD');
  if (egld > 0n && !directEgld)
    checks.push(
      bad(
        `It also sends ${formatUnits(egld, 18)} EGLD with the token transfer. The network refuses a token transfer that carries EGLD: carried out, it fails and the action is used up. mvxsafe never proposes it. Do not sign it.`
      )
    );
  if (!pin || call.contract !== pin.address) {
    const what =
      call.kind === 'cancel'
        ? 'cancel keys with cancel()'
        : `a payment with ${call.fn}`;
    checks.push(
      bad(
        `This sends ${what} to ${call.contract}, which looks like an mvxvest vesting, but ${pin ? `${call.contract} is not the mvxvest this site pins (${pin.address})` : 'this network has no mvxvest pinned'}. mvxsafe never proposes that. Do not sign it.`
      )
    );
    return { checks, need: 0n };
  }

  if (call.kind === 'cancel')
    return inspectCancel(call, safe, pin, checks, readAt);

  const batch = call.batch;
  if ('error' in batch) {
    checks.push(
      bad(
        `The vestings in this action could not be read: ${batch.error}. Do not sign it.`
      )
    );
    return { checks, need: 0n };
  }

  // What it pays, added up as mvxvest adds it up (VCD-05).
  const sums = sumsOf(call.payments);
  const tokens = [...sums.keys()].filter(
    (token) => token !== EGLD_IN_TRANSFERS
  );
  const token = tokens[0] ?? '';
  const paidToken = token ? (sums.get(token) ?? 0n) : 0n;
  const paidEgld = sums.get(EGLD_IN_TRANSFERS) ?? 0n;
  // Only a valid token identifier: any other is a shape mvxsafe never
  // proposes, said in red, never in a green line (X-22fbcc9765).
  const fungible =
    tokens.length === 1 &&
    TOKEN_ID.test(token) &&
    !token.match(/-[0-9a-f]{6}-[0-9a-f]+$/) &&
    token !== 'EGLD';
  const usual =
    fungible &&
    call.payments.filter((paid) => paid.token === token).length === 1 &&
    call.payments.filter((paid) => paid.token === EGLD_IN_TRANSFERS).length <=
      1;
  const beneficiaries = batch.entries.map((entry) => entry.beneficiary);
  const facts = await readVestingFacts(
    pin,
    safe,
    fungible ? token : undefined,
    beneficiaries
  );
  const { decimals } = fungible
    ? await readTokenMeta(token, false)
    : { decimals: null };

  // Everything below is worked out from what was read and the second given,
  // so a date that passes is worked out again from the same reads, with no
  // new one (VEST-03, audit of 8 Dec 2026).
  const early = [...checks];
  const judge = (now: number): VestingInspection => {
    const checks: Check[] = [...early];
    const contract = vestingContractProblem(pin, facts);
    checks.push(
      contract
        ? bad(contract)
        : ok(
            `mvxvest at ${pin.address} runs a release mvxsafe accepts (code hash ${facts.codeHash!.slice(0, 8)}...), with its keys ${pin.claimKey} and ${pin.cancelKey}.`
          )
    );
    if (facts.creationPaused)
      checks.push(
        bad(
          'mvxvest has paused the creation of vestings. Carried out now, this fails: the tokens come back to the safe and the action is used up.',
          true
        )
      );

    if (!usual) {
      const list = call.payments
        .map((paid) =>
          amountIn(
            paid.amount,
            paid.nonce > 0n
              ? keyIdentifier(paid.token, paid.nonce)
              : paid.token,
            null
          )
        )
        .join(', ');
      checks.push(
        bad(
          `It pays in ${call.payments.length} transfer${call.payments.length === 1 ? '' : 's'} (${list}), a shape mvxsafe never proposes: one transfer of one token${expectedFeeShape(facts) ? ' and one of EGLD for the fee' : ''}. ${tokens.length > 1 || !fungible ? 'mvxvest takes one fungible token only: carried out, it fails and the action is used up. ' : ''}Check it in the explorer with every board member.`
        )
      );
    }

    // What is paid against what mvxvest wants now.
    const expected = vestingPayment(batch.entries, facts);
    if (fungible) {
      if (paidToken === expected.tokenAmount && paidEgld === expected.egldFee) {
        checks.push(
          expected.tokenFee === 0n && expected.egldFee === 0n
            ? ok(
                `mvxvest's fees read zero now: it pays exactly the vestings' ${amountIn(expected.sum, token, decimals)}.`
              )
            : ok(
                `It pays exactly what mvxvest wants now: ${amountIn(expected.sum, token, decimals)} for the vestings, ${amountIn(expected.tokenFee, token, decimals)} of token fee (${facts.tokenFeeBps / 100}% of each) and ${egldOf(expected.egldFee)} of fee (${egldOf(facts.fee)} a vesting). The fees go to mvxvest's owner.`
              )
        );
      } else {
        checks.push(
          bad(
            `mvxvest's fees are now ${egldOf(facts.fee)} a vesting and ${facts.tokenFeeBps / 100}% of each, so it wants exactly ${amountIn(expected.tokenAmount, token, decimals)} and ${egldOf(expected.egldFee)}. This action pays ${amountIn(paidToken, token, decimals)} and ${egldOf(paidEgld)}. Carried out now it fails: the tokens come back to the safe and the action is used up. Discard it and propose it again.`,
            true
          )
        );
      }
      if (
        typeof facts.safeBalance === 'bigint' &&
        facts.safeBalance < paidToken
      )
        checks.push(
          bad(
            `The safe holds ${amountIn(facts.safeBalance, token, decimals)}, less than this pays. Carried out now, it fails.`,
            true
          )
        );
    }
    if (typeof facts.safeEgld === 'bigint' && facts.safeEgld < paidEgld)
      checks.push(
        bad(
          `The safe holds ${egldOf(facts.safeEgld)}, less than the ${egldOf(paidEgld)} of fees this pays. Carried out now, it fails.`,
          true
        )
      );
    if (!facts.safePayableBySc)
      checks.push(
        bad(
          'This safe is not payable by smart contracts: the cancel keys mvxvest sends back may never reach it. Do not sign it.'
        )
      );

    // The vestings themselves, held to the rules the form keeps (VCD-02, VCD-03).
    // mvxvest takes between 1 and its most (create.rs, ERR_BATCH_SIZE).
    if (batch.entries.length === 0)
      checks.push(
        bad(
          'It creates no vesting: mvxvest refuses an empty batch. Carried out, it fails and the action is used up. Do not sign it.'
        )
      );
    const max = batch.cancelable
      ? VESTING_LIMITS.batchCancelable
      : VESTING_LIMITS.contractBatch;
    if (batch.entries.length > max)
      checks.push(
        bad(
          `${batch.entries.length} vestings, where mvxvest takes at most ${max} in one transaction. Carried out, it fails and the action is used up.`
        )
      );
    const labelBytes = new TextEncoder().encode(batch.label).length;
    if (labelBytes > VESTING_LIMITS.labelBytes)
      checks.push(
        bad(
          `Its label is ${labelBytes} bytes, where mvxvest takes at most ${VESTING_LIMITS.labelBytes}. Carried out, it fails and the action is used up.`
        )
      );
    // Tranches dated in the past vest at creation: information for every
    // co-signer, not a mistake (past tranche dates, 8 Dec 2026). Each vesting's
    // share is in the list above; the batch's is said once here.
    const past = { vestings: 0, tranches: 0, cliffs: 0, curves: 0, amount: 0n };
    for (const [at, entry] of batch.entries.entries()) {
      const issues = entryIssues(entry, at, {
        safe,
        pin,
        now,
        payableContracts: facts.payableContracts,
        format: (raw) => amountIn(raw, token, decimals)
      });
      for (const issue of issues) {
        if (issue.kind === 'past') {
          past.vestings += 1;
          past.tranches += issue.tranches ?? 0;
          if ((issue.cliff ?? 0n) > 0n) past.cliffs += 1;
          if ((issue.curve ?? 0n) > 0n) past.curves += 1;
          past.amount += issue.amount ?? 0n;
        } else if (issue.kind === 'refused')
          checks.push(
            bad(
              `${issue.text} Carried out, the batch fails and the action is used up.`
            )
          );
        else if (issue.kind === 'shape')
          checks.push(bad(`${issue.text} Do not sign it.`));
        else checks.push(bad(issue.text));
      }
      // A contract that can receive the key may still never claim (VCD-06).
      if (
        entry.beneficiary !== safe &&
        entry.beneficiary !== pin.address &&
        (facts.payableContracts ?? []).includes(entry.beneficiary)
      ) {
        const line = `Vesting ${at + 1}: the beneficiary ${entry.beneficiary} is a contract. It can claim only if its own code can send the claim key back to mvxvest; a safe made with mvxsafe cannot.`;
        checks.push(
          batch.cancelable
            ? warn(line)
            : bad(`${line} Not cancelable, its tokens would stay locked.`)
        );
      }
    }
    if (past.vestings > 0)
      checks.push(
        warn(
          `Vests at creation, as of ${when(now)} when this card was worked out: ${releasesOf(past.tranches, past.cliffs, past.curves)} of ${past.vestings} vesting${past.vestings === 1 ? '' : 's'}. ${amountIn(past.amount, token, decimals)} in all can be claimed by ${past.vestings === 1 ? 'its beneficiary' : 'their beneficiaries'} as soon as this is carried out; each vesting's share is listed above. A tranche whose date passes before it is carried out vests at creation too.`
        )
      );
    const clock = clockLines('what vests at creation');
    checks.push(...clock.checks);
    checks.push(
      batch.cancelable
        ? ok(
            `Cancelable: mvxvest sends this safe one cancel key per vesting, ${batch.entries.length} in all. With a key the board can stop that vesting later and get back what has not vested.`
          )
        : warn(
            'Not cancelable: once carried out, nobody can stop these vestings or get their tokens back.'
          )
    );

    return {
      checks,
      details: {
        kind: 'create',
        contract: call.contract,
        token,
        decimals,
        cancelable: batch.cancelable,
        label: batch.label,
        entries: batch.entries,
        paidToken,
        paidEgld,
        now
      },
      need: vestingGasNeed({
        entries: batch.entries,
        cancelable: batch.cancelable,
        feesPaid:
          expected.tokenFee > 0n || expected.egldFee > 0n || paidEgld > 0n,
        actionBytes
      }),
      at: judge,
      ...(clock.hold ? { hold: true } : {})
    };
  };
  return judge(readAt ?? nowSeconds());
};

/** Whether mvxvest's fees now call for an EGLD transfer beside the token. */
const expectedFeeShape = (facts: { fee: bigint }) => facts.fee > 0n;

const inspectCancel = async (
  call: Extract<VestingCall, { kind: 'cancel' }>,
  safe: string,
  pin: NonNullable<ReturnType<typeof mvxvestFor>>,
  checks: Check[],
  readAt?: number
): Promise<VestingInspection> => {
  const facts = await readVestingFacts(pin, safe);
  const contract = vestingContractProblem(pin, facts);
  checks.push(
    contract
      ? bad(contract)
      : ok(
          `mvxvest at ${pin.address} runs a release mvxsafe accepts (code hash ${facts.codeHash!.slice(0, 8)}...).`
        )
  );
  if (call.unexpectedArguments)
    checks.push(
      bad(
        `It passes ${call.unexpectedArguments} argument(s) to cancel, which takes none. Do not sign it.`
      )
    );
  if (!facts.safePayableBySc)
    checks.push(
      bad(
        'This safe is not payable by smart contracts: what the cancel pays back may never reach it. Do not sign it.'
      )
    );

  // Each key read once, with the lines that do not change with the time.
  const read: {
    identifier: string;
    vesting: VestingState | null;
    decimals: number | null;
    lines: Check[];
    miscounted?: boolean;
  }[] = [];
  let need = 0n;
  // A key is one of a kind: the same key twice fails at carry-out (review of
  // PR #26). Each is read once.
  const times = new Map<string, number>();
  for (const key of call.keys as Payment[]) {
    const identifier = keyIdentifier(key.token, key.nonce);
    times.set(identifier, (times.get(identifier) ?? 0) + 1);
  }
  for (const [identifier, count] of times)
    if (count > 1)
      checks.push(
        bad(
          `It sends ${visible(identifier)} ${count} times, where a key is one of a kind. Carried out, it fails and the action is used up. Do not sign it.`
        )
      );
  const seen = new Set<string>();
  // Past KEYS_READ_LIMIT, a key is counted, not read: said below, and held.
  let readKeys = 0;
  let unread = 0;
  for (const key of call.keys as Payment[]) {
    const identifier = keyIdentifier(key.token, key.nonce);
    if (seen.has(identifier)) continue;
    seen.add(identifier);
    const lines: Check[] = [];
    if (key.token !== pin.cancelKey || key.nonce < 1n) {
      lines.push(
        bad(
          `${visible(identifier)} is not one of mvxvest's cancel keys (${pin.cancelKey}). Do not sign it.`
        )
      );
      read.push({ identifier, vesting: null, decimals: null, lines });
      continue;
    }
    if (readKeys >= KEYS_READ_LIMIT) {
      unread++;
      need += cancelGasNeed(1);
      continue;
    }
    readKeys++;
    if (key.amount !== 1n)
      lines.push(
        bad(
          `It sends ${key.amount} of ${identifier}, where a key is one of a kind. Carried out, it fails.`
        )
      );
    const held = await api<{ balance?: string }>(
      `/accounts/${safe}/nfts/${identifier}`
    ).then(
      () => true,
      () => false
    );
    if (!held)
      lines.push(
        bad(
          `The safe does not hold ${identifier} now. Carried out, this fails and the action is used up.`,
          true
        )
      );
    const vesting = await readVestingOfCancelKey(pin, Number(key.nonce));
    const { decimals } = vesting
      ? await readTokenMeta(vesting.token, false)
      : { decimals: null };
    const entry: (typeof read)[number] = {
      identifier,
      vesting,
      decimals,
      lines
    };
    read.push(entry);
    // The block time mvxvest gave with these figures moves the network's
    // clock forward when it is later. It stands for it when it could not be
    // read (review of PR #50).
    if (vesting) noteNetworkTime(vesting.timestamp);
    if (!vesting) {
      lines.push(
        bad(
          `mvxvest knows no vesting for ${identifier}. Carried out, this fails.`
        )
      );
      need += cancelGasNeed(1);
      continue;
    }
    // mvxvest loads the whole vesting to cancel it: its gas grows with its
    // tranches (audit VBD-04).
    need += cancelGasNeed(
      vesting.schedule.curve.kind === 'tranches'
        ? vesting.schedule.curve.tranches.length
        : 1
    );
    if (vesting.cancelledAt > 0) {
      lines.push(
        bad(
          `Vesting #${vesting.id} was already cancelled on ${when(vesting.cancelledAt)}. Carried out, this fails and the action is used up.`,
          true
        )
      );
      continue;
    }
    // A cancel key is a bearer NFT: anyone can create a look-alike vesting and
    // send its key here (audit FIN-CAL-02, 5 Dec 2026).
    if (vesting.creator !== safe)
      lines.push(
        warn(
          `This safe did not create vesting #${vesting.id}: ${vesting.creator} did, and its cancel key was sent here. Anyone can create a vesting with any beneficiary and label, so make sure this is the one the board means to cancel.`
        )
      );
    // mvxvest's own count is the one the card is worked out from at any
    // second: a vesting it counts otherwise cannot be said here. No figure
    // of mvxsafe's is shown for it (review of PR #50).
    const counted = vestedAtCreation(vesting, vesting.timestamp).amount;
    if (counted !== vesting.vested) {
      entry.miscounted = true;
      lines.push(
        bad(
          `mvxvest says ${amountIn(vesting.vested, vesting.token, decimals)} of vesting #${vesting.id} had vested on ${when(vesting.timestamp)}, where mvxsafe works out ${amountIn(counted, vesting.token, decimals)} from its schedule: what this cancel pays back cannot be said here. Do not sign it; check it in the explorer with every board member.`
        )
      );
    }
  }

  if (unread > 0)
    checks.push(
      bad(
        `It sends ${seen.size} different keys, where mvxsafe proposes one at a time; a card reads at most ${KEYS_READ_LIMIT} of mvxvest's cancel keys. The other ${unread} were not read: whether the safe holds them, and what cancelling them pays back, is not shown. Do not sign it. Sign and Carry it out are held.`
      )
    );

  const running = read.filter(
    ({ vesting }) => vesting && vesting.cancelledAt === 0
  );
  // What a cancel pays back is worked out from the schedule read, as mvxvest
  // works it out at the block that carries it out, so a date that passes
  // needs no new read (audit of 8 Dec 2026).
  const early = [...checks];
  const judge = (now: number): VestingInspection => {
    const checks: Check[] = [...early];
    // Clocks a day apart or a network clock lost: no figure of mvxsafe's at
    // all, only mvxvest's as it gave them (review of PR #50).
    const clock = clockLines('what has vested', true);
    // mvxvest has already answered for a later second than this one: what
    // has vested at it is not what the chain would count (review of PR #50).
    const latest = Math.max(
      0,
      ...running.map(({ vesting }) => vesting!.timestamp)
    );
    const beforeFigures = running.length > 0 && now < latest;
    if (beforeFigures && !clock.hold)
      clock.checks.unshift(
        bad(
          `mvxvest gave these figures for ${when(latest)}, later than the second this card would be worked out on (${when(now)}): what has vested cannot be said here. Load this page again.`
        )
      );
    const unsure = (clock.hold || beforeFigures) && running.length > 0;
    for (const { identifier, vesting, decimals, lines, miscounted } of read) {
      checks.push(...lines);
      if (!vesting || vesting.cancelledAt > 0 || miscounted || unsure) continue;
      const vested = vestedAtCreation(vesting, now).amount;
      const outcome = cancelOutcome({ ...vesting, vested });
      checks.push(
        ok(
          `${identifier} cancels vesting #${vesting.id} of ${vesting.beneficiary}${vesting.label ? `, ${quoted(vesting.label)}` : ''}. Cancelled as of ${when(now)} when this card was worked out: ${amountIn(outcome.toBeneficiary, vesting.token, decimals)} has vested and stays theirs to claim${outcome.alreadyClaimed > 0n ? ` (they have claimed ${amountIn(outcome.alreadyClaimed, vesting.token, decimals)} already)` : ''}. ${amountIn(outcome.toSafe, vesting.token, decimals)} not yet vested comes back to this safe. The later it is carried out, the more will have vested.`
        )
      );
    }
    if (running.length > 0) checks.push(...clock.checks);
    const held =
      read.some(({ miscounted }) => miscounted) || unsure || unread > 0;
    return {
      checks,
      details: {
        kind: 'cancel',
        contract: call.contract,
        keys: read.map(({ identifier, vesting, decimals, miscounted }) => ({
          identifier,
          vesting,
          decimals,
          ...(miscounted ? { miscounted } : {})
        })),
        ...(unsure ? {} : { now })
      },
      need: need || cancelGasNeed(1),
      at: judge,
      ...(held ? { hold: true } : {})
    };
  };
  return judge(readAt ?? networkNow());
};

// Address is used to read a beneficiary as a contract in the details.
export const isContractAddress = (address: string) => {
  try {
    return Address.newFromBech32(address).isSmartContract();
  } catch {
    return false;
  }
};

const bigOf = (bytes?: Uint8Array) => {
  let value = 0n;
  for (const byte of bytes ?? []) value = value * 256n + BigInt(byte);
  return value;
};

/**
 * A key of the pinned mvxvest leaving the safe any other way than its own
 * cancel on mvxvest: whoever then holds a cancel key can cancel that vesting
 * and take what has not vested, and whoever holds a claim key claims what it
 * releases (review of PR #26). Red, naming the vesting when it can be read.
 */
export const keyLeavingChecks = async ({
  to,
  endpoint,
  args,
  safe
}: {
  to: string;
  endpoint: string;
  args: Uint8Array[];
  safe: string;
}): Promise<Check[]> => {
  const pin = mvxvestFor(networkName);
  if (!pin || to !== safe) return [];
  let receiver = '';
  let after = '';
  const sent: Payment[] = [];
  if (
    endpoint === 'ESDTNFTTransfer' &&
    args.length >= 4 &&
    args[3].length === 32
  ) {
    receiver = new Address(args[3]).toBech32();
    after = textOf(args[4]);
    sent.push({
      token: textOf(args[0]),
      nonce: u64Of(args[1]),
      amount: bigOf(args[2])
    });
  } else if (
    endpoint === 'MultiESDTNFTTransfer' &&
    args.length >= 2 &&
    args[0].length === 32
  ) {
    receiver = new Address(args[0]).toBech32();
    const count = Number(u64Of(args[1]));
    if (!Number.isInteger(count) || count < 1 || args.length < 2 + count * 3)
      return [];
    for (let at = 0; at < count; at++) {
      const [token, nonce, amount] = args.slice(2 + at * 3, 5 + at * 3);
      sent.push({
        token: textOf(token),
        nonce: u64Of(nonce),
        amount: bigOf(amount)
      });
    }
    after = textOf(args[2 + count * 3]);
  } else return [];
  const cancelsOnMvxvest = receiver === pin.address && after === 'cancel';
  const where = `to ${receiver}${after ? `, calling ${plainOrQuoted(after)} there,` : ''}`;
  const checks: Check[] = [];
  // Each key said once, and at most KEYS_READ_LIMIT vestings read for a
  // card; a key past them is said without its vesting (X-2d2a9b8e2e).
  const said = new Set<string>();
  let reads = 0;
  for (const key of sent) {
    const raw = keyIdentifier(key.token, key.nonce);
    if (said.has(raw)) continue;
    said.add(raw);
    const identifier = visible(raw);
    if (key.token === pin.cancelKey && !cancelsOnMvxvest) {
      let vesting: VestingState | null = null;
      if (reads < KEYS_READ_LIMIT) {
        reads++;
        try {
          vesting = await readVestingOfCancelKey(pin, Number(key.nonce));
        } catch {
          // Said without the vesting.
        }
      }
      const { decimals } = vesting
        ? await readTokenMeta(vesting.token, false)
        : { decimals: null };
      checks.push(
        bad(
          vesting
            ? `It sends ${identifier}, the cancel key of vesting #${vesting.id} (to ${vesting.beneficiary}), ${where} instead of cancelling it on mvxvest. Whoever holds it can cancel that vesting and take what has not vested: ${amountIn(cancelOutcome(vesting).toSafe, vesting.token, decimals)} now. Do not sign it.`
            : `It sends ${identifier}, one of mvxvest's cancel keys, ${where} instead of cancelling on mvxvest. Whoever holds it can cancel that vesting and take what has not vested. Do not sign it.`
        )
      );
    } else if (key.token === pin.claimKey) {
      checks.push(
        bad(
          `It sends ${identifier}, a claim key of mvxvest, ${where}. Whoever holds it claims what the vesting releases. Do not sign it unless the board means to give that away.`
        )
      );
    }
  }
  return checks;
};
