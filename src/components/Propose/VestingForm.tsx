import { Address } from '@multiversx/sdk-core';
import { useCallback, useEffect, useState } from 'react';
import { Info, Tip } from 'components/Info';
import { VestingDetails } from 'components/Pending/VestingDetails';
import { proposeVestings } from 'multisig/actions';
import { clockDoubt, nowSeconds } from 'multisig/clock';
import { formatUnits } from 'multisig/describe';
import { feeOf } from 'multisig/gas';
import { forget } from 'multisig/network';
import { TokenBalance } from 'multisig/reads';
import {
  batchBudget,
  entryTotal,
  pastKeyOf,
  VESTING_LIMITS,
  VestingFacts,
  vestingPayment,
  vestingProblem
} from 'multisig/vesting';
import {
  pinnedMvxvest,
  readPayableContracts,
  readVestingFacts
} from 'multisig/vestingReads';
import { parseVestingRows, scheduleLines } from 'multisig/vestingRows';
import { explainWalletFailure } from 'multisig/walletFailure';
import { FormProps } from './CallForm';
import {
  CheckLine,
  field,
  hint,
  input,
  labelRow,
  primaryButton,
  quietButton,
  StuckNote,
  usePromptGate,
  useStuck
} from './shared';

// "Create vestings": the safe pays mvxvest and calls createBatch itself, so it
// is the creator: the cancel keys and every refund a cancel pays stay in the
// safe, and no token passes through a signer's own wallet. One row per tranche;
// what the signers will read is shown before anything is proposed, and every
// check the card makes is made here first.
//
// A tranche dated at or before now vests at creation, claimable at once. That
// is taken only as a choice: the form says what each vesting and the batch can
// claim at once, and Propose waits for a tick tied to exactly those tranches,
// which the builder compares again when it builds (past tranche dates, 8 Dec
// 2026; PTD-05 of the review of PR #47). The box is there only beside the
// amounts it stands for (PTD-06).

/** Said when a tranche date passes between what the form showed and Propose. */
const DATE_PASSED =
  'A tranche date has passed since this was shown. Check what vests at creation, then propose again.';
// What vests at creation cannot be said on clocks a day apart (review of PR
// #48): nothing is proposed on them.
const CLOCKS_APART =
  "This computer's clock and the network's differ by more than a day, so what vests at creation cannot be said. Check this computer's clock and set it if it is wrong, then load this page again. If it is right, the time the MultiversX API gives is off: try again later.";
const CLOCK_UNREAD =
  "The network's clock could not be read: the dates here are judged on this computer's clock alone.";

const PLACEHOLDER = [
  'erd1..., 2027-05-01, 250000',
  'erd1..., 2027-11-01, 250000'
].join('\n');

export const VestingForm = ({
  safe,
  signer,
  tokens,
  disabled = false,
  disabledReason,
  onBusyChange,
  onProposed,
  prompt
}: FormProps & { tokens: TokenBalance[] }) => {
  const pin = pinnedMvxvest();
  const fungible = tokens.filter((token) =>
    /^[A-Z0-9]{3,10}-[0-9a-f]{6}$/.test(token.identifier)
  );
  const [tokenId, setTokenId] = useState(fungible[0]?.identifier ?? '');
  const [cancelable, setCancelable] = useState(true);
  const [label, setLabel] = useState('');
  const [rows, setRows] = useState('');
  const [facts, setFacts] = useState<VestingFacts | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState('');
  const [busy, setBusy] = useState(false);
  const ownGate = usePromptGate(onBusyChange);
  const gate = prompt ?? ownGate;
  const [error, setError] = useState('');
  const stuck = useStuck(busy);
  // One person's schedule, written into the rows.
  const [who, setWho] = useState('');
  const [total, setTotal] = useState('');
  const [first, setFirst] = useState('');
  const [count, setCount] = useState('8');
  const [every, setEvery] = useState('6');
  const [scheduleError, setScheduleError] = useState('');
  // The tranches in the past the proposer ticked for, as pastKeyOf gives them.
  const [pastTicked, setPastTicked] = useState('');

  const token = fungible.find((candidate) => candidate.identifier === tokenId);
  const decimals = token?.decimals ?? 18;

  const read = useCallback(async () => {
    if (!pin || !tokenId) return null;
    setReading(true);
    setReadError('');
    try {
      const found = await readVestingFacts(pin, safe, tokenId);
      setFacts(found);
      return found;
    } catch {
      setReadError(
        'mvxvest could not be read just now, so nothing can be proposed. Try again in a moment.'
      );
      return null;
    } finally {
      setReading(false);
    }
  }, [pin, safe, tokenId]);

  useEffect(() => {
    setFacts(null);
    read();
  }, [read]);

  const parsed = parseVestingRows(rows, decimals);
  const entries = parsed.entries;
  // A beneficiary that is a contract must be read as payable by contracts,
  // or mvxvest's claim key would fail or be stranded (audit VBD-02).
  const contracts = entries
    .map((entry) => entry.beneficiary)
    .filter((address) => {
      try {
        return (
          address !== safe && Address.newFromBech32(address).isSmartContract()
        );
      } catch {
        return false;
      }
    });
  const contractKey = [...new Set(contracts)].sort().join(',');
  const [payable, setPayable] = useState<{ key: string; list: string[] }>({
    key: '',
    list: []
  });
  useEffect(() => {
    if (!pin || !contractKey) return;
    let alive = true;
    readPayableContracts(pin, safe, contractKey.split(',')).then(
      (list) => alive && setPayable({ key: contractKey, list }),
      () => alive && setPayable({ key: contractKey, list: [] })
    );
    return () => {
      alive = false;
    };
  }, [pin, safe, contractKey]);
  const payableContracts = payable.key === contractKey ? payable.list : [];

  if (!pin) return null;

  const now = nowSeconds();
  const pastKey = pastKeyOf(entries, now, tokenId);
  const pastConfirmed = pastKey !== '' && pastTicked === pastKey;
  const factsNow = facts ? { ...facts, payableContracts } : null;
  const doubt = clockDoubt();
  const clockProblem = doubt === 'apart' ? CLOCKS_APART : '';
  const problem =
    parsed.problem ||
    clockProblem ||
    (factsNow && entries.length > 0
      ? vestingProblem({
          pin,
          facts: factsNow,
          safe,
          token: tokenId,
          cancelable,
          label,
          entries,
          decimals,
          pastTicked,
          now
        })
      : '');
  const payment = facts ? vestingPayment(entries, facts) : null;
  const feesOn = Boolean(facts && (facts.fee > 0n || facts.tokenFeeBps > 0));
  const budget =
    entries.length > 0 && factsNow && !problem
      ? batchBudget({
          pin,
          safe,
          token: tokenId,
          cancelable,
          label,
          entries,
          facts: factsNow
        })
      : null;
  // Contracts that can receive the key may still never claim it.
  const contractNotes = [...new Set(payableContracts)].map((address) => ({
    tone: cancelable ? ('warn' as const) : ('bad' as const),
    text: `${address} is a contract. It can claim only if its own code can send the claim key back to mvxvest; a safe made with mvxsafe cannot.${cancelable ? '' : ' Not cancelable, its tokens would stay locked.'}`
  }));
  const ready = Boolean(
    facts && token && entries.length > 0 && !problem && !reading
  );

  const addSchedule = () => {
    const made = scheduleLines({
      beneficiary: who,
      total,
      decimals,
      first,
      count: Number(count),
      everyMonths: Number(every)
    });
    setScheduleError(made.problem);
    if (made.problem) return;
    setRows((current) =>
      current.trim() ? `${current.trimEnd()}\n${made.lines}` : made.lines
    );
    setWho('');
    setTotal('');
  };

  const submit = async () => {
    // A second press while the first waits for the wallet proposes nothing.
    if (busy) return;
    setError('');
    if (!ready || disabled || !facts) return;
    const mine = gate.open();
    if (!mine) return;
    setBusy(true);
    let reachedWallet = false;
    let sent = false;
    try {
      // A tranche date passed since the form showed what vests at creation:
      // the tick was for fewer tranches, so it is asked for again.
      if (pastKeyOf(entries, nowSeconds(), tokenId) !== pastKey) {
        setPastTicked('');
        throw new Error(DATE_PASSED);
      }
      // Read again now: a fee changed since the form showed it makes the
      // vesting fail after its signatures (mvxvest wants the payment exactly).
      forget(safe);
      const now = await readVestingFacts(
        pin,
        safe,
        tokenId,
        entries.map((entry) => entry.beneficiary)
      );
      const before = vestingPayment(entries, facts);
      const after = vestingPayment(entries, now);
      setFacts(now);
      // That read asked the network's clock too: clocks found a day apart
      // only now refuse the batch as the drawn form would (re-review of PR
      // #48).
      if (clockDoubt() === 'apart') throw new Error(CLOCKS_APART);
      // And after that read: it takes seconds, and a date can pass during it.
      // The builder is given the same second, so it judges what was checked.
      const builtAt = nowSeconds();
      if (pastKeyOf(entries, builtAt, tokenId) !== pastKey) {
        setPastTicked('');
        throw new Error(DATE_PASSED);
      }
      if (
        before.tokenAmount !== after.tokenAmount ||
        before.egldFee !== after.egldFee
      ) {
        throw new Error(
          "mvxvest's fees changed just now. Check the new figures below, then propose again."
        );
      }
      reachedWallet = true;
      await proposeVestings(signer, safe, {
        pin,
        facts: now,
        token: tokenId,
        cancelable,
        label,
        entries,
        decimals,
        // What was ticked, not a yes: the builder refuses the batch if what is
        // in the past when it builds is anything else (PTD-05).
        pastTicked,
        // On the clock the form judged it by: the network's when this
        // computer's is behind (VEST-04).
        now: builtAt
      });
      sent = true;
      // Proposed: the same batch is not one press away from a duplicate.
      setRows('');
      setLabel('');
      setPastTicked('');
    } catch (failure) {
      if (!gate.newerOpen(mine)) {
        setError(
          reachedWallet
            ? explainWalletFailure(failure, 'The proposal')
            : String((failure as Error)?.message ?? failure)
        );
      }
    }
    if (gate.isMine(mine)) setBusy(false);
    gate.close(mine);
    if (reachedWallet) onProposed(sent);
  };

  const labelBytes = new TextEncoder().encode(label).length;

  return (
    <div className='mt-4'>
      {fungible.length === 0 ? (
        <p className={hint}>This safe holds no token to vest.</p>
      ) : (
        <div className={field}>
          <label className={labelRow} htmlFor='vest-token'>
            Token
            <Info text='The token the vestings pay out. The safe pays mvxvest the whole batch at once. mvxvest holds it until each tranche vests.' />
          </label>
          <select
            id='vest-token'
            value={tokenId}
            onChange={(event) => setTokenId(event.target.value)}
            className={input}
          >
            {fungible.map((candidate) => (
              <option key={candidate.identifier} value={candidate.identifier}>
                {candidate.identifier}:{' '}
                {formatUnits(BigInt(candidate.balance), candidate.decimals)}{' '}
                held
              </option>
            ))}
          </select>
        </div>
      )}

      <label className='mt-3 flex items-center gap-2 text-xs text-[#9AA0A6]'>
        <input
          type='checkbox'
          checked={cancelable}
          onChange={(event) => setCancelable(event.target.checked)}
        />
        Cancelable: mvxvest gives this safe one cancel key per vesting
        {/* From the limits the form keeps: it said 49 where it takes 48
            (review of PR #47). */}
        <Info
          text={`With a cancel key the board can stop that vesting later: what has vested stays the beneficiary's, the rest comes back to the safe. Without one, nobody can ever stop it. At most ${VESTING_LIMITS.batchCancelable} cancelable vestings per proposal, ${VESTING_LIMITS.batch} otherwise.`}
        />
      </label>

      <div className={field}>
        <label className={labelRow} htmlFor='vest-label'>
          Label
          <Info
            text={`Shown with every vesting, here and on mvxvest's own site, for example "Grants 2027". At most 64 bytes.`}
          />
        </label>
        <input
          id='vest-label'
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          className={input}
          placeholder='Grants 2027'
        />
        <p className={hint}>
          {labelBytes} of {VESTING_LIMITS.labelBytes} bytes
        </p>
      </div>

      <details className='mt-3 rounded-lg border border-[#2A2A32] p-3 text-xs text-[#9AA0A6]'>
        <summary className='cursor-pointer'>
          Add a schedule for one person
        </summary>
        <div className='mt-2 grid gap-2 sm:grid-cols-2'>
          <input
            aria-label='Beneficiary'
            value={who}
            onChange={(event) => setWho(event.target.value)}
            className={input}
            placeholder='erd1...'
          />
          <input
            aria-label='Total'
            value={total}
            onChange={(event) => setTotal(event.target.value)}
            className={input}
            placeholder='Total, for example 1000000'
          />
          <input
            aria-label='First tranche'
            value={first}
            onChange={(event) => setFirst(event.target.value)}
            className={input}
            placeholder='First tranche, 2027-05-01 (UTC)'
          />
          <div className='flex gap-2'>
            <input
              aria-label='Tranches'
              value={count}
              onChange={(event) => setCount(event.target.value)}
              className={input}
              placeholder='Tranches'
            />
            <input
              aria-label='Every how many months'
              value={every}
              onChange={(event) => setEvery(event.target.value)}
              className={input}
              placeholder='Every N months'
            />
          </div>
        </div>
        <p className={hint}>
          Equal tranches, the rounding remainder in the last one, on the same
          day of the month.
        </p>
        <button
          type='button'
          onClick={addSchedule}
          className={`${quietButton} mt-2`}
        >
          Add these tranches to the rows
        </button>
        {scheduleError && (
          <p className='mt-1 text-[#F87171]'>{scheduleError}</p>
        )}
      </details>

      <div className={field}>
        <label className={labelRow} htmlFor='vest-rows'>
          Tranches, one a line: beneficiary, date (UTC), amount
          <Info text='Paste straight from a spreadsheet: commas, semicolons or tabs. Each person gets one vesting with all their lines as its tranches. Amounts take a dot for decimals and no thousands separators.' />
        </label>
        <textarea
          id='vest-rows'
          value={rows}
          onChange={(event) => setRows(event.target.value)}
          rows={8}
          spellCheck={false}
          className={`${input} font-mono text-xs`}
          placeholder={PLACEHOLDER}
        />
        <p className={hint}>
          {entries.length} vesting{entries.length === 1 ? '' : 's'},{' '}
          {parsed.tranches} tranche
          {parsed.tranches === 1 ? '' : 's'}
        </p>
      </div>

      {reading && <p className={hint}>Reading mvxvest and the safe...</p>}
      {readError && <CheckLine check={{ tone: 'bad', text: readError }} />}

      {facts && (
        <CheckLine
          check={
            feesOn
              ? {
                  tone: 'warn',
                  text: `mvxvest charges ${formatUnits(facts.fee, 18)} EGLD a vesting and ${facts.tokenFeeBps / 100}% of each, paid by the safe to mvxvest's owner${payment && entries.length > 0 ? `: ${formatUnits(payment.tokenFee, decimals)} ${tokenId} and ${formatUnits(payment.egldFee, 18)} EGLD for this batch` : ''}. To create without fees, mvxvest's owner can set both to zero first (setFee 0 and setTokenFee 0), then propose this.`
                }
              : {
                  tone: 'ok',
                  text: "mvxvest's fees read zero now: the safe pays only the vestings."
                }
          }
        />
      )}

      {entries.length > 0 && facts && payment && (
        <>
          <p className='mt-4 text-xs text-[#6B7280]'>The signers will see:</p>
          <VestingDetails
            details={{
              kind: 'create',
              contract: pin.address,
              token: tokenId,
              decimals,
              cancelable,
              label,
              entries: entries.map((entry) => ({
                ...entry,
                total: entryTotal(entry)
              })),
              paidToken: payment.tokenAmount,
              paidEgld: payment.egldFee,
              now
            }}
          />
          {/* Only beside the amounts it stands for (PTD-06). */}
          {pastKey !== '' && (
            <label className='mt-3 flex items-start gap-2 text-xs text-[#FBBF24]'>
              <input
                type='checkbox'
                className='mt-0.5'
                checked={pastConfirmed}
                onChange={(event) =>
                  setPastTicked(event.target.checked ? pastKey : '')
                }
              />
              Some tranches are in the past. They can be claimed as soon as the
              vesting is created.
            </label>
          )}
          {budget !== null && (
            <p className={hint}>
              Carrying it out is given{' '}
              {(Number(budget) / 1e6).toLocaleString('en-US', {
                maximumFractionDigits: 1
              })}
              M gas, what devnet measured for these sizes plus a fifth: about{' '}
              {(Number(feeOf(budget, 16)) / 1e18).toFixed(4)} EGLD for whoever
              carries it out.
            </p>
          )}
        </>
      )}

      {contractNotes.map((note) => (
        <CheckLine key={note.text} check={note} />
      ))}
      {problem && <CheckLine check={{ tone: 'bad', text: problem }} />}
      {doubt === 'unread' && facts && (
        <CheckLine check={{ tone: 'warn', text: CLOCK_UNREAD }} />
      )}
      {error && <p className='mt-3 text-xs text-[#F87171]'>{error}</p>}

      <div className='mt-4'>
        <Tip text='Puts the batch in front of the board. Your wallet will ask you to sign this proposal, which costs a small network fee and moves nothing by itself.'>
          <button
            type='button'
            disabled={busy || disabled || gate.prompting || !ready}
            onClick={submit}
            className={primaryButton}
          >
            {busy ? 'Waiting for your wallet...' : 'Propose'}
          </button>
        </Tip>
        {disabled && !busy && disabledReason && (
          <p className={hint}>{disabledReason}</p>
        )}
        {busy && stuck && (
          <StuckNote
            onStartOver={() => {
              setBusy(false);
              gate.giveUp();
            }}
          />
        )}
      </div>
    </div>
  );
};
