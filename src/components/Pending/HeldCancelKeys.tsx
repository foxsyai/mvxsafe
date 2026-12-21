import { useCallback, useEffect, useRef, useState } from 'react';
import { Info } from 'components/Info';
import { formatUnits, quoted, readTokenMeta } from 'multisig/describe';
import {
  HeldCancelKeyList,
  KEYS_READ_UNASKED,
  pinnedMvxvest,
  readCancelKeyVestings,
  readHeldCancelKeys
} from 'multisig/vestingReads';

// In the safe's holdings: the mvxvest cancel keys it holds, each with the
// vesting it can stop, so the board sees what it controls (brief of 6 Nov
// 2026). Read only when the safe holds any NFT at all. Anyone can send the
// safe keys of their own, so every key is counted but only the first few
// vestings are read on a visit, and more when asked: a thousand keys were
// minutes of reads ahead of the checks that release Sign (F-153515b06a).

export const HeldCancelKeys = ({
  safe,
  nftCount
}: {
  safe: string;
  nftCount: number;
}) => {
  const pin = pinnedMvxvest();
  const [keys, setKeys] = useState<HeldCancelKeyList | null>(null);
  const [decimals, setDecimals] = useState<Record<string, number | null>>({});
  const [failed, setFailed] = useState(false);
  const [reading, setReading] = useState(false);
  // False once the holdings are gone: what is still to read is not asked for.
  const alive = useRef(true);

  /** The decimals of every token among the vestings read, then the list. */
  const show = useCallback(async (held: HeldCancelKeyList) => {
    const tokens = [
      ...new Set(
        held.flatMap((key) => (key.vesting ? [key.vesting.token] : []))
      )
    ];
    const metas = await Promise.all(
      tokens.map((token) => readTokenMeta(token, false))
    );
    if (!alive.current) return;
    setDecimals(
      Object.fromEntries(tokens.map((token, at) => [token, metas[at].decimals]))
    );
    setKeys(held);
    setFailed(false);
  }, []);

  useEffect(() => {
    alive.current = true;
    if (!pin || nftCount === 0) return;
    let current = true;
    const live = () => current && alive.current;
    readHeldCancelKeys(pin, safe, {
      vestingsOf: KEYS_READ_UNASKED,
      alive: live
    })
      .then(async (held) => {
        if (live()) await show(held);
      })
      .catch(() => live() && setFailed(true));
    return () => {
      current = false;
      alive.current = false;
    };
  }, [pin, safe, nftCount, show]);

  const readMore = async () => {
    if (!pin || !keys || reading) return;
    setReading(true);
    try {
      await show(
        await readCancelKeyVestings(pin, keys, {
          vestingsOf: KEYS_READ_UNASKED,
          alive: () => alive.current
        })
      );
    } catch {
      if (alive.current) setFailed(true);
    }
    if (alive.current) setReading(false);
  };

  if (!pin || nftCount === 0) return null;
  if (failed)
    return (
      <li className='text-xs text-[#FBBF24]'>
        Its mvxvest cancel keys could not be read just now.
      </li>
    );
  if (!keys || keys.length === 0) return null;

  const amount = (raw: bigint, token: string) => {
    const known = decimals[token];
    return known === null || known === undefined
      ? `${raw} base units`
      : formatUnits(raw, known);
  };

  const read = keys.filter((key) => !key.notRead);
  const notRead = keys.length - read.length;
  const readMoreLabel = reading
    ? 'Reading...'
    : `Read the vestings of ${Math.min(notRead, KEYS_READ_UNASKED)} more keys`;

  return (
    <li className='border-t border-[#2A2A32] pt-2'>
      <p className='flex items-center text-[#9AA0A6]'>
        mvxvest cancel keys: {keys.length}
        {keys.more ? ' or more' : ''}
        <Info text="The safe gets one for each cancelable vesting it creates, and anyone can send it one of theirs: each says who created its vesting. With a key the board can stop that vesting: what has vested stays the beneficiary's, the rest comes back to the safe. Propose it under Cancel a vesting." />
      </p>
      <ul className='mt-1 space-y-1 text-xs text-[#6B7280]'>
        {read.map((key) => (
          <li key={key.identifier} className='[overflow-wrap:anywhere]'>
            <span className='font-mono text-[#9AA0A6]'>{key.identifier}</span>{' '}
            {key.vesting ? (
              <>
                vesting #{key.vesting.id}
                {key.vesting.label ? `, ${quoted(key.vesting.label)}` : ''}, to{' '}
                <span className='font-mono'>{key.vesting.beneficiary}</span>:{' '}
                <span className='text-white'>
                  {amount(key.vesting.total, key.vesting.token)}{' '}
                  {key.vesting.token}
                </span>
                , {amount(key.vesting.vested, key.vesting.token)} vested
                {key.vesting.cancelledAt > 0 ? ', cancelled' : ''}
                {key.vesting.creator !== safe && (
                  <span className='text-[#FBBF24]'>
                    {' '}
                    (created by{' '}
                    <span className='font-mono'>{key.vesting.creator}</span>,
                    not this safe)
                  </span>
                )}
              </>
            ) : key.unread ? (
              'its vesting could not be read just now'
            ) : (
              'mvxvest knows no vesting for it'
            )}
          </li>
        ))}
      </ul>
      {notRead > 0 && (
        <p className='mt-1 text-xs text-[#6B7280]'>
          {`${notRead.toLocaleString('en-US')} more held, their vestings not read yet. `}
          <button
            type='button'
            disabled={reading}
            onClick={readMore}
            className='text-[#FF6E0A] hover:underline disabled:opacity-60'
          >
            {readMoreLabel}
          </button>
        </p>
      )}
    </li>
  );
};
