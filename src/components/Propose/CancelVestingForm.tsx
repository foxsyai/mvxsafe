import { useCallback, useEffect, useRef, useState } from 'react';
import { Tip } from 'components/Info';
import { VestingDetails } from 'components/Pending/VestingDetails';
import { proposeCancelVesting } from 'multisig/actions';
import { formatUnits, quoted, readTokenMeta } from 'multisig/describe';
import { forget } from 'multisig/network';
import { cancelProblem, VestingFacts } from 'multisig/vesting';
import {
  cancelOutcome,
  HeldCancelKey,
  HeldCancelKeyList,
  KEYS_READ_UNASKED,
  pinnedMvxvest,
  readCancelKeyVestings,
  readHeldCancelKey,
  readHeldCancelKeys,
  readVestingFacts,
  readVestingOfCancelKey,
  VestingState
} from 'multisig/vestingReads';
import { explainWalletFailure } from 'multisig/walletFailure';
import { FormProps } from './CallForm';
import {
  CheckLine,
  hint,
  input,
  primaryButton,
  quietButton,
  StuckNote,
  usePromptGate,
  useStuck
} from './shared';

// "Cancel a vesting": the safe sends one of the cancel keys it holds back to
// mvxvest with cancel(). What has vested stays the beneficiary's; what has not
// comes back to the safe. Each key is shown with the vesting it stops and what
// stopping it now would do.
//
// Anyone can send the safe keys of their own, thousands of them, so the form
// shows the keys as soon as they are listed, reads the first few vestings and
// the others when asked and takes a key by its identifier, past the list
// (F-84801e5b93, 21 Dec 2026).

export const CancelVestingForm = ({
  safe,
  signer,
  disabled = false,
  disabledReason,
  onBusyChange,
  onProposed,
  prompt
}: FormProps) => {
  const pin = pinnedMvxvest();
  const [keys, setKeys] = useState<HeldCancelKeyList | null>(null);
  // Keys read on their own: one chosen before its turn or named by identifier.
  const [own, setOwn] = useState<Record<number, HeldCancelKey>>({});
  // By token: absent while they are being read, null when they cannot be.
  const [decimals, setDecimals] = useState<Record<string, number | null>>({});
  const [facts, setFacts] = useState<VestingFacts | null>(null);
  const [readError, setReadError] = useState('');
  const [listing, setListing] = useState(false);
  const [named, setNamed] = useState('');
  const [namedError, setNamedError] = useState('');
  const [chosen, setChosen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const ownGate = usePromptGate(onBusyChange);
  const gate = prompt ?? ownGate;
  const [error, setError] = useState('');
  const stuck = useStuck(busy);
  // False once the form is closed: what is still to read is not asked for.
  const alive = useRef(true);
  const reads = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** The decimals of the tokens of these keys' vestings not known yet. */
  const learnDecimals = useCallback(async (held: HeldCancelKey[]) => {
    const tokens = [
      ...new Set(
        held.flatMap((key) => (key.vesting ? [key.vesting.token] : []))
      )
    ];
    const metas = await Promise.all(
      tokens.map((token) => readTokenMeta(token, false))
    );
    if (!alive.current) return;
    setDecimals((known) => ({
      ...known,
      ...Object.fromEntries(
        tokens.map((token, at) => [token, metas[at].decimals])
      )
    }));
  }, []);

  const read = useCallback(
    async (fresh = false) => {
      if (!pin) return;
      const mine = ++reads.current;
      const live = () => alive.current && reads.current === mine;
      setReadError('');
      setListing(true);
      // "Read the keys again" means now, not the minute-old list in the cache.
      // The key chosen goes too: one past the first ones comes back not read
      // and nothing would read it (review of the merged fixes, 21 Dec 2026).
      if (fresh) {
        forget(safe);
        setOwn({});
        setChosen(null);
      }
      try {
        // Each is shown when it comes: the facts do not wait for the keys.
        await Promise.all([
          readHeldCancelKeys(pin, safe, {
            vestingsOf: KEYS_READ_UNASKED,
            alive: live,
            onProgress: (list) => {
              if (!live()) return;
              setKeys(list);
              void learnDecimals(list);
            }
          }).then(async (held) => {
            await learnDecimals(held);
            if (live()) setKeys(held);
          }),
          readVestingFacts(pin, safe).then((found) => {
            if (live()) setFacts(found);
          })
        ]);
      } catch {
        if (live()) {
          setReadError(
            "The safe's cancel keys could not be read just now. Try again in a moment."
          );
        }
      }
      if (live()) setListing(false);
    },
    [pin, safe, learnDecimals]
  );

  useEffect(() => {
    read();
  }, [read]);

  /** One key's vesting, read now, whatever its place in the list. */
  const readOne = async (held: { identifier: string; nonce: number }) => {
    if (!pin) return;
    const { identifier, nonce } = held;
    let key: HeldCancelKey;
    try {
      key = {
        identifier,
        nonce,
        vesting: await readVestingOfCancelKey(pin, nonce)
      };
    } catch {
      key = { identifier, nonce, vesting: null, unread: true };
    }
    await learnDecimals([key]);
    if (!alive.current) return;
    setOwn((before) => ({ ...before, [key.nonce]: key }));
  };

  const readMore = async () => {
    if (!pin || !keys || listing) return;
    const mine = ++reads.current;
    const live = () => alive.current && reads.current === mine;
    setListing(true);
    const more = await readCancelKeyVestings(pin, keys, {
      vestingsOf: KEYS_READ_UNASKED,
      alive: live,
      onProgress: (list) => {
        if (!live()) return;
        setKeys(list);
        void learnDecimals(list);
      }
    });
    await learnDecimals(more);
    if (!live()) return;
    setKeys(more);
    setListing(false);
  };

  const readNamed = async () => {
    if (!pin) return;
    const identifier = named.trim();
    setNamedError('');
    try {
      const held = await readHeldCancelKey(pin, safe, identifier);
      if (!alive.current) return;
      if (!held) {
        setNamedError(
          `This safe does not hold ${identifier || 'that key'}. A cancel key of mvxvest reads ${pin.cancelKey}- and then its number in hex, as the explorer shows it.`
        );
        return;
      }
      await readOne(held);
      if (alive.current) setChosen(held.nonce);
    } catch {
      if (alive.current) {
        setNamedError('This key could not be read just now. Try again.');
      }
    }
  };

  if (!pin) return null;

  // The list, with the keys read on their own in place of those not read;
  // while there is no list (still read or failed), the keys read on their
  // own, one named by its identifier among them.
  const shown: HeldCancelKey[] = keys
    ? [
        ...keys.map((listed) =>
          own[listed.nonce] && (listed.notRead || listed.unread)
            ? own[listed.nonce]
            : listed
        ),
        ...Object.values(own).filter(
          (extra) => !keys.some((listed) => listed.nonce === extra.nonce)
        )
      ]
    : Object.values(own);
  const notRead = shown.filter((held) => held.notRead).length;

  const amountsRead = (vesting: VestingState) =>
    decimals[vesting.token] !== undefined;
  const key = shown.find((candidate) => candidate.nonce === chosen) ?? null;
  const problem =
    key && facts
      ? cancelProblem({
          pin,
          facts,
          collection: pin.cancelKey,
          nonce: key.nonce
        }) ||
        (key.notRead
          ? 'The vesting of this key is being read.'
          : key.unread
            ? 'The vesting of this key could not be read just now. Read the keys again.'
            : !key.vesting
              ? 'mvxvest knows no vesting for this key.'
              : key.vesting.cancelledAt > 0
                ? 'This vesting was already cancelled.'
                : !amountsRead(key.vesting)
                  ? 'The amounts of this vesting are being read.'
                  : '')
      : '';
  const ready = Boolean(key && facts && !problem);

  const submit = async () => {
    // A second press while the first waits for the wallet proposes nothing.
    if (busy) return;
    setError('');
    if (!ready || disabled || !key || !facts) return;
    const mine = gate.open();
    if (!mine) return;
    setBusy(true);
    let sent = false;
    try {
      await proposeCancelVesting(signer, safe, {
        pin,
        facts,
        collection: pin.cancelKey,
        nonce: key.nonce
      });
      sent = true;
      setChosen(null);
    } catch (failure) {
      if (!gate.newerOpen(mine)) {
        setError(explainWalletFailure(failure, 'The proposal'));
      }
    }
    if (gate.isMine(mine)) setBusy(false);
    gate.close(mine);
    onProposed(sent);
  };

  const amount = (raw: bigint, token: string) => {
    const known = decimals[token];
    return known === null || known === undefined
      ? `${raw} base units of ${token}`
      : `${formatUnits(raw, known)} ${token}`;
  };

  return (
    <div className='mt-4'>
      {readError && <CheckLine check={{ tone: 'bad', text: readError }} />}
      {keys === null && !readError && (
        <p className={hint}>Reading the safe&apos;s cancel keys...</p>
      )}
      {keys && keys.length === 0 && (
        <p className={hint}>
          This safe holds no cancel key of mvxvest ({pin.cancelKey}). It gets
          one for each cancelable vesting it creates, and anyone can send it one
          of theirs.
        </p>
      )}
      {shown.length > 0 && (
        <ul className='mt-2 space-y-2'>
          {shown.map((held) => {
            const vesting = held.vesting;
            // One not read yet can be chosen: choosing it reads it.
            const over = !held.notRead && (!vesting || vesting.cancelledAt > 0);
            const outcome = vesting ? cancelOutcome(vesting) : null;
            return (
              <li key={held.identifier}>
                <label
                  className={`flex gap-2 rounded-lg border p-3 text-xs ${chosen === held.nonce ? 'border-[#FF6E0A]' : 'border-[#2A2A32]'} ${over ? 'opacity-60' : 'cursor-pointer'}`}
                >
                  <input
                    type='radio'
                    name='cancel-key'
                    disabled={over}
                    checked={chosen === held.nonce}
                    onChange={() => {
                      setChosen(held.nonce);
                      if (held.notRead) void readOne(held);
                    }}
                  />
                  <span className='text-[#9AA0A6] [overflow-wrap:anywhere]'>
                    <span className='font-mono text-white'>
                      {held.identifier}
                    </span>
                    {vesting ? (
                      <>
                        {' '}
                        stops vesting #{vesting.id}
                        {vesting.label ? `, ${quoted(vesting.label)}` : ''}, to{' '}
                        <span className='font-mono text-white'>
                          {vesting.beneficiary}
                        </span>
                        :{' '}
                        {amountsRead(vesting)
                          ? `${amount(vesting.total, vesting.token)} in all.`
                          : 'reading its amounts...'}{' '}
                        {vesting.creator !== safe && (
                          <span className='text-[#FBBF24]'>
                            Created by{' '}
                            <span className='font-mono'>{vesting.creator}</span>
                            , not this safe: make sure it is the one you
                            mean.{' '}
                          </span>
                        )}
                        {vesting.cancelledAt > 0
                          ? 'Already cancelled.'
                          : outcome &&
                            amountsRead(vesting) &&
                            `Cancelled now, ${amount(outcome.toBeneficiary, vesting.token)} stays theirs to claim and ${amount(outcome.toSafe, vesting.token)} comes back to this safe.`}
                      </>
                    ) : held.notRead ? (
                      ' its vesting is not read yet: choose it to read it.'
                    ) : held.unread ? (
                      ' its vesting could not be read just now. Read the keys again.'
                    ) : (
                      ' mvxvest knows no vesting for this key.'
                    )}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {keys?.more && (
        <p className={hint}>
          The list stops at the first 10,000 keys the network lists. A key past
          them can be named below.
        </p>
      )}
      {notRead > 0 && (
        <button
          type='button'
          disabled={listing}
          onClick={readMore}
          className={`${quietButton} mr-2 mt-3`}
        >
          {listing
            ? 'Reading...'
            : `Read the vestings of ${Math.min(notRead, KEYS_READ_UNASKED)} more keys`}
        </button>
      )}
      <button
        type='button'
        onClick={() => read(true)}
        className={`${quietButton} mt-3`}
      >
        Read the keys again
      </button>

      <div className='mt-4'>
        <label htmlFor='cancel-key-named' className={hint}>
          Or name a cancel key by its identifier, as the explorer shows it
        </label>
        <div className='mt-1 flex gap-2'>
          <input
            id='cancel-key-named'
            value={named}
            onChange={(event) => setNamed(event.target.value)}
            placeholder={`${pin.cancelKey}-01`}
            className={input}
          />
          <button type='button' onClick={readNamed} className={quietButton}>
            Read this key
          </button>
        </div>
        {namedError && (
          <p className='mt-1 text-xs text-[#F87171]'>{namedError}</p>
        )}
      </div>

      {key?.vesting && amountsRead(key.vesting) && (
        <VestingDetails
          details={{
            kind: 'cancel',
            contract: pin.address,
            keys: [
              {
                identifier: key.identifier,
                vesting: key.vesting,
                decimals: decimals[key.vesting.token] ?? null
              }
            ]
          }}
        />
      )}
      {problem && <CheckLine check={{ tone: 'bad', text: problem }} />}
      {error && <p className='mt-3 text-xs text-[#F87171]'>{error}</p>}

      <div className='mt-4'>
        <Tip text='Puts the cancel in front of the board. Your wallet will ask you to sign this proposal, which costs a small network fee and moves nothing by itself.'>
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
