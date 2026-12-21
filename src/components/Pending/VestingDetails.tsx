import { formatUnits, visible } from 'multisig/describe';
import { utcMinute, vestedAtCreation } from 'multisig/vesting';
import type { AtCreation, Schedule } from 'multisig/vesting';
import { releasesOf } from 'multisig/vestingCard';
import type { VestingDetails as Details } from 'multisig/vestingCard';

// Under the sentence of a vesting action: every vesting it creates, with each
// date and amount, or the vesting a cancel key stops and what that does now.
// What a signer checks against what the board agreed, line by line. A tranche
// dated at or before the moment it was read vests at creation: it is marked,
// and what each vesting and the batch can claim at once is said, the same in
// the form and on the card (past tranche dates, 8 Dec 2026).

// Total, so a date past any calendar cannot throw while the card is drawn
// (VEST-01, audit of 8 Dec 2026).
const when = utcMinute;

const amount = (raw: bigint, decimals: number | null) =>
  decimals === null
    ? `${raw.toString()} base units`
    : formatUnits(raw, decimals);

const box =
  'mt-3 rounded-lg border border-[#2A2A32] bg-[#0E0E12] p-3 text-xs text-[#9AA0A6]';
const amber = 'text-[#FBBF24]';

/**
 * What of one vesting vests at creation: "2 tranches", "its cliff release",
 * "what its linear schedule has released" (the last two built by hand only).
 */
const shareOf = (share: AtCreation, schedule: Schedule) =>
  [
    share.tranches > 0 || (share.cliff === 0n && share.curve === 0n)
      ? `${share.tranches} tranche${share.tranches === 1 ? '' : 's'}`
      : '',
    share.cliff > 0n ? 'its cliff release' : '',
    share.curve > 0n
      ? `what its ${schedule.curve.kind} schedule has released`
      : ''
  ]
    .filter(Boolean)
    .join(' and ');
const mono = 'font-mono text-white [overflow-wrap:anywhere]';

const ScheduleLines = ({
  schedule,
  decimals,
  now
}: {
  schedule: Schedule;
  decimals: number | null;
  /** When given, tranches dated at or before it are marked as vesting at creation. */
  now?: number;
}) => {
  const { curve } = schedule;
  if (curve.kind === 'tranches') {
    // A cliff after the first tranche holds every tranche dated before it,
    // one in the past included: listed at its date like a cliff release, and
    // the tranches it holds said so (PTD-02, review of PR #47).
    const holds = curve.tranches.some(
      (tranche) => tranche.time < schedule.cliff
    );
    const readAt = now ?? -Infinity;
    const vests = readAt >= schedule.cliff;
    // A release at the cliff, on top of the curve: listed like a tranche, and
    // said for what it is (audit VCD-02). mvxsafe never proposes one.
    const cliff =
      schedule.cliffAmount > 0n ? (
        <li key='cliff' className='text-[#F87171]'>
          {when(schedule.cliff)}: {amount(schedule.cliffAmount, decimals)} at
          the cliff, on top of the tranches
          {vests && ' (vests at creation)'}
        </li>
      ) : holds ? (
        <li key='cliff' className='text-[#F87171]'>
          {when(schedule.cliff)}: the cliff. Nothing vests before it
        </li>
      ) : null;
    // In order of time: the cliff before the first tranche it does not hold.
    const at = curve.tranches.findIndex(
      (tranche) => tranche.time >= schedule.cliff
    );
    const lines = curve.tranches.map((tranche) => (
      <li key={tranche.time}>
        <span className='text-[#6B7280]'>{when(tranche.time)}:</span>{' '}
        <span className='text-white'>{amount(tranche.amount, decimals)}</span>
        {vests && tranche.time <= readAt ? (
          <span className={amber}> (vests at creation)</span>
        ) : (
          // Only on a card that knows the time and the cliff is still to come:
          // a cancel card has no `now` (re-review of PR #47).
          now !== undefined &&
          now < schedule.cliff &&
          tranche.time < schedule.cliff && (
            <span className='text-[#F87171]'> (waits for the cliff)</span>
          )
        )}
      </li>
    ));
    if (cliff) lines.splice(at === -1 ? lines.length : at, 0, cliff);
    return <ul className='mt-1 space-y-0.5'>{lines}</ul>;
  }
  return (
    <p className='mt-1'>
      {curve.kind === 'linear' ? 'Linear' : `Stepped every ${curve.interval} s`}{' '}
      from {when(schedule.start)}, cliff {when(schedule.cliff)} with{' '}
      {amount(schedule.cliffAmount, decimals)}, ending {when(schedule.end)}
    </p>
  );
};

export const VestingDetails = ({ details }: { details: Details }) => {
  if (details.kind === 'cancel') {
    return (
      <div className={box}>
        {details.keys.map((key) => {
          const vesting = key.vesting;
          return (
            <div key={key.identifier} className='mt-2 first:mt-0'>
              <p>
                Cancel key <span className={mono}>{visible(key.identifier)}</span>
              </p>
              {vesting ? (
                <>
                  <p className='mt-1'>
                    Vesting #{vesting.id}
                    {vesting.label ? `, "${visible(vesting.label)}"` : ''}, to{' '}
                    <span className={mono}>{vesting.beneficiary}</span>
                  </p>
                  <p className='mt-1'>
                    {amount(vesting.total, key.decimals)} {visible(vesting.token)} in
                    all;{' '}
                    {vesting.cancelledAt > 0
                      ? `vested ${amount(vesting.vested, key.decimals)}`
                      : key.miscounted || details.now === undefined
                        ? `vested ${amount(vesting.vested, key.decimals)} on ${when(vesting.timestamp)} as mvxvest reports it`
                        : `vested by ${when(details.now)} ${amount(vestedAtCreation(vesting, details.now).amount, key.decimals)}`}
                    , claimed {amount(vesting.claimed, key.decimals)}
                    {vesting.cancelledAt > 0
                      ? `; already cancelled ${when(vesting.cancelledAt)}`
                      : ''}
                  </p>
                  <ScheduleLines
                    schedule={vesting.schedule}
                    decimals={key.decimals}
                  />
                </>
              ) : (
                <p className='mt-1 text-[#F87171]'>
                  mvxvest knows no vesting for this key.
                </p>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  const now = details.now;
  const atCreation = details.entries.map((entry) =>
    now === undefined
      ? { tranches: 0, cliff: 0n, curve: 0n, amount: 0n }
      : vestedAtCreation(entry, now)
  );
  // By amount, whatever the curve: mvxvest's vested_at at the second the
  // card was read (PTD-01, review of PR #47).
  const past = atCreation.filter((share) => share.amount > 0n);
  const pastAmount = past.reduce((sum, share) => sum + share.amount, 0n);
  const pastTranches = past.reduce((sum, share) => sum + share.tranches, 0);
  const pastCliffs = past.filter((share) => share.cliff > 0n).length;
  const pastCurves = past.filter((share) => share.curve > 0n).length;

  return (
    <div className={box}>
      <p>
        {details.entries.length} vesting
        {details.entries.length === 1 ? '' : 's'} of{' '}
        <span className={mono}>{visible(details.token)}</span>
        {details.label ? `, labelled "${visible(details.label)}"` : ''},{' '}
        {details.cancelable ? 'cancelable' : 'not cancelable'}. Paid:{' '}
        <span className='text-white'>
          {amount(details.paidToken, details.decimals)}{' '}
          {visible(details.token)}
        </span>
        {details.paidEgld > 0n && (
          <span className='text-white'>
            {' '}
            and {formatUnits(details.paidEgld, 18)} EGLD
          </span>
        )}
        .
      </p>
      {now !== undefined && (
        // On every batch, so a signer can tell the second it was judged at,
        // also when nothing vests at creation (VEST-02, VEST-04).
        <p className='mt-1 text-[#6B7280]'>
          Worked out as of {when(now)}: what is dated up to then vests at
          creation.
        </p>
      )}
      {past.length > 0 && (
        <p className={`mt-1 ${amber}`}>
          Claimable as soon as it is created, in all:{' '}
          {amount(pastAmount, details.decimals)}{' '}
          {visible(details.token)} (
          {releasesOf(pastTranches, pastCliffs, pastCurves)} of {past.length}{' '}
          vesting
          {past.length === 1 ? '' : 's'})
        </p>
      )}
      <ol className='mt-2 space-y-2'>
        {details.entries.map((entry, at) => (
          <li key={`${entry.beneficiary}-${at}`}>
            <p>
              {at + 1}. <span className={mono}>{entry.beneficiary}</span>:{' '}
              <span className='text-white'>
                {amount(entry.total, details.decimals)}{' '}
                {visible(details.token)}
              </span>
            </p>
            {atCreation[at].amount > 0n && (
              <p className={amber}>
                Claimable as soon as it is created:{' '}
                {amount(atCreation[at].amount, details.decimals)}{' '}
                {visible(details.token)} ({shareOf(atCreation[at], entry.schedule)})
              </p>
            )}
            <ScheduleLines
              schedule={entry.schedule}
              decimals={details.decimals}
              now={now}
            />
          </li>
        ))}
      </ol>
    </div>
  );
};
