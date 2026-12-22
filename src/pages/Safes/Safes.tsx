import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AddressLine } from 'components/Address';
import { Info, Tip } from 'components/Info';
import { Role, RoleBadge } from 'components/RoleBadge';
import { KnownSafe } from 'config/safes';
import { useGetAccount, useGetIsLoggedIn } from 'lib';
import { clearCache, forget } from 'multisig/network';
import {
  CodeSeen,
  featuredToken,
  formatUsd,
  IDENTITY_LINE,
  LOW_LIQUIDITY,
  readCard,
  readUserRole,
  SafeCard,
  tokensNotReadLine
} from 'multisig/reads';
import {
  addSafe,
  exportSafes,
  getAllSafes,
  importSafes,
  isValidSafeAddress,
  MAX_IMPORT_SIZE,
  nameInUse,
  removeSafe
} from 'multisig/savedSafes';

const panel =
  'rounded-xl border border-[#2A2A32] bg-[#121218] p-5 transition-colors hover:border-[#FF6E0A]/70';
// A safe you sit on the board of is outlined, so your own safes stand out in a
// list that may also hold ones you are only watching.
const panelMine = panel.replace('border-[#2A2A32]', 'border-[#FF6E0A]/50');

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/**
 * The balances of a card kept from the last visit, checked field by field, or
 * null. A card was checked one level deep, so a null token or amount in
 * storage still took the whole list down (web audit BRW-05, 21 Oct 2026).
 * What is pending and for whom is not kept: a "needs you" from before a
 * signature landed is worse than "...", so those wait for a fresh read
 * (7 Oct 2026).
 */
const cachedBalances = (card: any): SafeCard | null => {
  if (!Array.isArray(card?.tokens) || !finite(card?.egld)) return null;
  const quorum = (value: unknown) => (finite(value) ? value : null);
  return {
    address: typeof card.address === 'string' ? card.address : '',
    egld: card.egld,
    quorum: quorum(card.quorum),
    boardSize: quorum(card.boardSize),
    worthUsd: finite(card.worthUsd) ? card.worthUsd : 0,
    // Kept with the tokens it speaks of (X-7cda0ba60d).
    ...(card.tokensNotRead === null || finite(card.tokensNotRead)
      ? { tokensNotRead: card.tokensNotRead }
      : {}),
    // What runs at the address, and who owns it, belong to the numbers read
    // with them: without them a contract running other code, or one a wallet
    // can replace alone, showed as a safe in good standing until the next
    // read landed (FIN-WEB-02, 5 Dec 2026).
    ...(['known', 'other', 'unverified'].includes(card.identity)
      ? { identity: card.identity }
      : {}),
    ...(typeof card.ownerAddress === 'string'
      ? { ownerAddress: card.ownerAddress }
      : {}),
    tokens: card.tokens
      .filter(
        (token: any) =>
          typeof token?.identifier === 'string' && finite(token?.amount)
      )
      .map((token: any) => ({
        identifier: token.identifier,
        ticker: typeof token.ticker === 'string' ? token.ticker : '',
        name: typeof token.name === 'string' ? token.name : '',
        balance: typeof token.balance === 'string' ? token.balance : '0',
        decimals: finite(token.decimals) ? token.decimals : 0,
        amount: token.amount,
        ...(finite(token.valueUsd) ? { valueUsd: token.valueUsd } : {}),
        ...(token.lowLiquidity === true ? { lowLiquidity: true } : {})
      }))
  };
};

export const Safes = () => {
  const [safes, setSafes] = useState<KnownSafe[]>(getAllSafes());
  // The last numbers we saw, kept for this browser session only, so coming back
  // to the list shows something at once instead of seven rows of dots while the
  // API is asked again at two requests a second.
  const [cards, setCards] = useState<Record<string, SafeCard>>(() => {
    // Only cards that look like cards: storage can hold anything, and one with
    // no token list used to take the whole page down (web audit WEB-05).
    try {
      const stored = JSON.parse(
        window.sessionStorage.getItem('mvxsafe.cards') ?? '{}'
      );
      const kept: Record<string, SafeCard> = {};
      if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
        for (const [address, card] of Object.entries(
          stored as Record<string, any>
        )) {
          const balances = cachedBalances(card);
          if (balances) kept[address] = balances;
        }
      }
      return kept;
    } catch {
      return {};
    }
  });
  const [done, setDone] = useState(0);
  const navigate = useNavigate();
  const [newAddress, setNewAddress] = useState('');
  const [newName, setNewName] = useState('');
  const [error, setError] = useState('');
  // What an import did: a result, not an error (backlog of the 21 Oct audit).
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [roles, setRoles] = useState<Record<string, Role>>({});
  // Safes whose last read was refused; they are being asked again.
  const [unread, setUnread] = useState<Set<string>>(new Set());
  // What the API said of the contracts whose last read was refused.
  const [codeSeen, setCodeSeen] = useState<Record<string, CodeSeen>>({});

  const listAlive = useRef(true);
  useEffect(() => {
    listAlive.current = true;
    return () => {
      listAlive.current = false;
    };
  }, []);

  const isLoggedIn = useGetIsLoggedIn();
  const { address: connected } = useGetAccount();

  // One pass over the list: each safe's numbers and, when a wallet is connected,
  // what that wallet may do with it. Sequential on purpose, the public API
  // allows about two requests a second per visitor.
  // One safe: its role first (one request, it decides the badge and the
  // highlight), then its card. Errors leave that safe without numbers rather
  // than breaking the page for the others.
  // The wallet the newest pass reads for. A role read for an earlier wallet
  // that answers late is not that wallet's role (web audit BRW-01).
  const readingFor = useRef('');
  const readOne = useCallback(
    async (safe: KnownSafe, connectedAddress: string): Promise<boolean> => {
      if (connectedAddress) {
        try {
          const role = (await readUserRole(
            safe.address,
            connectedAddress
          )) as Role;
          if (readingFor.current === connectedAddress) {
            setRoles((current) => ({ ...current, [safe.address]: role }));
          }
        } catch {
          // No role shown is the honest answer when it could not be read.
        }
      }
      try {
        const card = await readCard(safe.address, connectedAddress);
        setCards((current) => {
          const next = { ...current, [safe.address]: card };
          try {
            window.sessionStorage.setItem(
              'mvxsafe.cards',
              JSON.stringify(next)
            );
          } catch {
            // A browser that refuses storage simply does not remember.
          }
          return next;
        });
        setCodeSeen((current) => {
          if (!current[safe.address]) return current;
          const next = { ...current };
          delete next[safe.address];
          return next;
        });
        setUnread((current) => {
          if (!current.has(safe.address)) return current;
          const next = new Set(current);
          next.delete(safe.address);
          return next;
        });
        return true;
      } catch (failure) {
        // Refused or lost: marked, and asked again by itself (see retryLater).
        const seen = (failure as { seen?: CodeSeen } | undefined)?.seen;
        if (seen)
          setCodeSeen((current) => ({ ...current, [safe.address]: seen }));
        setUnread((current) => new Set(current).add(safe.address));
        return false;
      }
    },
    []
  );

  // Cards whose read was refused are read again by themselves, 5 s, 10 s,
  // then every 30 s, for as long as the list is open: two cards used to stay
  // on "..." for good after a slow moment of the API (7 Oct 2026).
  const retryTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => retryTimers.current.forEach(clearTimeout), []);

  // Every pass over the list has a number, and only the newest one counts.
  // Pressing Refresh while the list was reading used to leave the older pass
  // running: its reads went on counting toward "N of 7" (up to "12 of 7") and
  // its end switched the button back to Refresh while the new pass still read
  // (10 Oct 2026).
  const round = useRef(0);

  const retryLater = useCallback(
    (failed: KnownSafe[], connectedAddress: string, attempt: number) => {
      const delay = Math.min(30000, 5000 * Math.pow(2, attempt));
      const mine = round.current;
      retryTimers.current.push(
        setTimeout(async () => {
          const still: KnownSafe[] = [];
          for (const safe of failed) {
            if (!listAlive.current || round.current !== mine) return;
            if (!(await readOne(safe, connectedAddress))) still.push(safe);
          }
          if (still.length > 0 && listAlive.current && round.current === mine) {
            retryLater(still, connectedAddress, attempt + 1);
          }
        }, delay)
      );
    },
    [readOne]
  );

  const load = useCallback(
    async (list: KnownSafe[], connectedAddress: string) => {
      const mine = ++round.current;
      readingFor.current = connectedAddress;
      // This pass reads every safe, so the retries an older pass left behind go.
      retryTimers.current.forEach(clearTimeout);
      retryTimers.current = [];
      setLoading(true);
      setDone(0);
      // Roles belong to one wallet: none survive a disconnect, a new wallet or
      // a safe that cannot be read this time (web audit WEB-02).
      setRoles({});

      // Three safes at a time. The queue underneath paces the individual
      // requests, so this only decides how many conversations run at once.
      const pending = [...list];
      const failed: KnownSafe[] = [];
      const worker = async () => {
        for (;;) {
          // Left the list, or a newer pass started: stop, so nothing queues
          // behind it and nothing counts twice.
          if (!listAlive.current || round.current !== mine) return;
          const safe = pending.shift();
          if (!safe) return;
          const read = await readOne(safe, connectedAddress);
          if (round.current !== mine) return;
          if (!read) failed.push(safe);
          setDone((count) => count + 1);
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      if (round.current !== mine) return;
      setLoading(false);
      if (failed.length > 0 && listAlive.current)
        retryLater(failed, connectedAddress, 0);
    },
    [readOne, retryLater]
  );

  useEffect(() => {
    load(safes, isLoggedIn ? connected : '');
  }, [safes, isLoggedIn, connected, load]);

  // A transaction sent from any page lands seconds later. The list reads
  // again when it has, instead of showing a count from before it landed.
  useEffect(() => {
    // Only the safes the transaction touched are read again; the others keep
    // their cached answers and their cards as they are.
    const again = (event: Event) => {
      const touched: string[] = (event as CustomEvent).detail?.addresses ?? [];
      for (const safe of safes.filter((candidate) =>
        touched.includes(candidate.address)
      )) {
        forget(safe.address);
        readOne(safe, isLoggedIn ? connected : '');
      }
    };
    window.addEventListener('mvxsafe:settled', again);
    return () => window.removeEventListener('mvxsafe:settled', again);
  }, [safes, isLoggedIn, connected, readOne]);

  const handleAdd = () => {
    setNotice('');
    const address = newAddress.trim();
    if (!isValidSafeAddress(address)) {
      setError('That does not look like a MultiversX address.');
      return;
    }
    if (newName.trim() && nameInUse(newName)) {
      setError(
        'A safe in your list already goes by that name. Choose another, so the two cannot be mistaken.'
      );
      return;
    }
    addSafe({ name: newName.trim() || 'Safe', address });
    setNewAddress('');
    setNewName('');
    setError('');
    setSafes(getAllSafes());
  };

  const handleRemove = (address: string) => {
    removeSafe(address);
    setSafes(getAllSafes());
  };

  const handleExport = () => {
    const blob = new Blob([exportSafes()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'mvxsafe-safes.json';
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = async (file?: File) => {
    if (!file) return;
    setError('');
    setNotice('');
    // Refused before it is read: reading a huge file froze the tab.
    if (file.size > MAX_IMPORT_SIZE) {
      setError('That file is too large to be a list of safes.');
      return;
    }
    try {
      const { added, skipped, renamed, named, namesMarked, namesNotStored } =
        importSafes(await file.text());
      setSafes(getAllSafes());
      // The names of addresses are said too: they are shown in place of the
      // addresses, and one that clashed is marked (FIN-WEB-03).
      const names = named
        ? ` Named ${named} address${named === 1 ? '' : 'es'}.${namesMarked ? ` ${namesMarked} of those names ${namesMarked === 1 ? 'was' : 'were'} already in use for another address, and ${namesMarked === 1 ? 'is' : 'are'} marked "(imported)".` : ''}`
        : namesNotStored
          ? ` The ${namesNotStored} name${namesNotStored === 1 ? '' : 's'} for addresses in it could not be stored in this browser, which may be full, so ${namesNotStored === 1 ? 'it was' : 'they were'} not imported.`
          : '';
      setNotice(
        added === 0 && skipped === 0 && !named && !namesNotStored
          ? 'That file held nothing to add.'
          : `${added === 0 && skipped === 0 ? 'No safes to add.' : `Added ${added}${skipped ? `, skipped ${skipped} already here or invalid` : ''}.${renamed ? ` ${renamed} had a name already in use, and ${renamed === 1 ? 'is' : 'are'} marked "(imported)".` : ''}`}${names}`
      );
    } catch (failure: any) {
      setError(failure?.message ?? 'That file could not be read.');
    }
  };

  const handleRefresh = () => {
    clearCache();
    setCards({});
    setRoles({});
    load(safes, isLoggedIn ? connected : '');
  };

  return (
    <div className='mx-auto w-full max-w-5xl px-4 py-10'>
      <div className='flex flex-wrap items-end justify-between gap-4'>
        {/* The intro runs the full width of the cards underneath; the buttons
            keep their own row and all three share one width. On a phone they
            split the row in three equal columns, so the page never scrolls
            sideways (it did while "Reading 5 of 7..." was showing). */}
        <div className='min-w-[18rem] flex-1'>
          <p className='text-xs font-semibold tracking-[0.25em] text-[#FF6E0A]'>
            MULTIVERSX MULTISIG
          </p>
          <h1 className='mt-2 text-3xl font-semibold text-white'>Safes</h1>
          <p className='mt-1 text-sm text-[#9AA0A6]'>
            Add any MultiversX multisig to watch it. Connect your wallet and the
            ones you sit on the board of, running the multisig mvxsafe knows,
            become yours to act on.
          </p>
        </div>
        <div className='grid w-full grid-cols-3 gap-2 sm:flex sm:w-auto sm:shrink-0 sm:items-center'>
          <Tip text='Writes your list to a file: names and addresses only, nothing secret.'>
            <button
              type='button'
              onClick={handleExport}
              disabled={safes.length === 0}
              className='w-full rounded-lg border border-[#2A2A32] px-3 py-2 text-center text-sm text-[#9AA0A6] hover:border-[#FF6E0A] hover:text-white disabled:opacity-40 sm:w-auto sm:min-w-[9.5rem]'
            >
              Export
            </button>
          </Tip>
          <Tip text='Reads a list back, on another browser or another machine. Safes already here are left alone.'>
            <label className='w-full cursor-pointer rounded-lg border border-[#2A2A32] px-3 py-2 text-center text-sm text-[#9AA0A6] hover:border-[#FF6E0A] hover:text-white sm:w-auto sm:min-w-[9.5rem]'>
              Import
              <input
                type='file'
                accept='application/json,.json'
                className='hidden'
                onChange={(event) => handleImport(event.target.files?.[0])}
              />
            </label>
          </Tip>
          <Tip text='Reads every safe from the chain again, ignoring what was remembered.'>
            <button
              type='button'
              onClick={handleRefresh}
              aria-label={
                loading ? `Reading ${done} of ${safes.length} safes` : undefined
              }
              className='w-full rounded-lg border border-[#2A2A32] px-3 py-2 text-center text-sm whitespace-nowrap text-[#9AA0A6] hover:border-[#FF6E0A] hover:text-white sm:w-auto sm:min-w-[9.5rem]'
            >
              {loading ? (
                <>
                  <span className='hidden sm:inline'>Reading </span>
                  {done} of {safes.length}...
                </>
              ) : (
                'Refresh'
              )}
            </button>
          </Tip>
        </div>
      </div>

      {safes.length === 0 && (
        <div className='mt-6 rounded-xl border border-dashed border-[#2A2A32] bg-[#121218] p-8 text-center'>
          <p className='text-white'>No safes yet.</p>
          <p className='mx-auto mt-2 max-w-md text-sm text-[#6B7280]'>
            Add a multisig contract address below and it appears here, stored in
            this browser only. Nothing is sent anywhere and no account is
            needed.
          </p>
        </div>
      )}

      <div className='mt-8 grid gap-4 sm:grid-cols-2'>
        {safes.map((safe) => {
          const card = cards[safe.address];
          const primary = card ? featuredToken(card.tokens) : undefined;
          // Newer than the card while the safe is not read, but only where the
          // API said something: a code hash or owner it left out keeps what
          // the card showed (review of PR #57, 22 Dec 2026).
          const notRead = unread.has(safe.address)
            ? codeSeen[safe.address]
            : undefined;
          const contract: Partial<CodeSeen> | undefined = notRead
            ? {
                identity:
                  notRead.identity === 'unverified' && card
                    ? card.identity
                    : notRead.identity,
                ownerAddress: notRead.ownerAddress || card?.ownerAddress
              }
            : card;

          return (
            <div
              key={safe.address}
              role='link'
              tabIndex={0}
              onClick={() => navigate(`/safe/${safe.address}`)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  navigate(`/safe/${safe.address}`);
                }
              }}
              className={`relative cursor-pointer ${
                roles[safe.address] === 'BoardMember' ||
                roles[safe.address] === 'Proposer'
                  ? panelMine
                  : panel
              }`}
            >
              <div>
                <h2 className='pr-7 text-lg font-semibold text-white'>
                  {safe.name}
                </h2>

                {/* The badge sits on the address line, hard against the right
                    edge, so the X can live in the corner without pushing it out
                    of alignment. */}
                <div className='mt-1 flex flex-wrap items-center justify-between gap-2'>
                  <AddressLine
                    address={safe.address}
                    className='text-xs text-[#6B7280]'
                  />
                  <RoleBadge
                    role={
                      isLoggedIn ? (roles[safe.address] ?? 'Unknown') : 'None'
                    }
                  />
                </div>

                {/* Top right, like closing a window. */}
                <button
                  type='button'
                  onClick={(event) => {
                    event.stopPropagation();
                    handleRemove(safe.address);
                  }}
                  title='Take this safe out of your list. The safe itself is untouched.'
                  aria-label='Remove this safe from the list'
                  className='absolute top-2 right-2 flex h-6 w-6 items-center justify-center rounded text-[#6B7280] hover:bg-[#FF6E0A]/10 hover:text-[#FF6E0A]'
                >
                  <svg
                    width='13'
                    height='13'
                    viewBox='0 0 24 24'
                    fill='none'
                    aria-hidden
                  >
                    <path
                      d='M6 6l12 12M18 6L6 18'
                      stroke='currentColor'
                      strokeWidth='2.2'
                      strokeLinecap='round'
                    />
                  </svg>
                </button>
              </div>

              <dl className='mt-4 flex items-start justify-between gap-6 text-sm'>
                <div>
                  {/* The EGLD always and a token only under it: anyone can
                      send a safe a token, under a name and in an amount of
                      their choosing and one used to take the EGLD's place on
                      the card (F-fbdd3a851c, 21 Dec 2026). */}
                  <dt className='text-xs text-[#6B7280]'>EGLD</dt>
                  <dd className='mt-1 text-white'>
                    {card ? card.egld.toFixed(2) : '...'}
                  </dd>
                  {primary && (
                    <>
                      <dt className='mt-2 text-xs text-[#6B7280]'>
                        {primary.identifier}
                      </dt>
                      <dd className='mt-1 text-white'>
                        {primary.amount.toLocaleString('en-US', {
                          maximumFractionDigits: 0
                        })}
                        <span className='ml-1.5 text-xs text-[#6B7280]'>
                          {primary.valueUsd
                            ? formatUsd(primary.valueUsd)
                            : primary.lowLiquidity
                              ? LOW_LIQUIDITY
                              : 'no price known'}
                        </span>
                      </dd>
                    </>
                  )}
                </div>
                <div className='text-right'>
                  <dt className='text-xs text-[#6B7280]'>Signatures needed</dt>
                  <dd className='mt-1 text-white'>
                    {/* Null is not a multisig. 0 is one nothing protects: any
                        member or proposer can carry out anything (WBX-01). */}
                    {!card ? (
                      '...'
                    ) : card.quorum === null ? (
                      'not a multisig'
                    ) : card.quorum === 0 ? (
                      <>
                        <span
                          title='Its quorum is 0: no action needs a signature.'
                          className='font-semibold text-[#F87171]'
                        >
                          0
                        </span>
                        {card.boardSize ? ` of ${card.boardSize}` : ''}
                      </>
                    ) : card.boardSize ? (
                      `${card.quorum} of ${card.boardSize}`
                    ) : (
                      card.quorum
                    )}
                  </dd>
                </div>
              </dl>

              {/* The token read stopped at its limit: a token past it, maybe
                  the one this card would lead with, is not on it
                  (X-7cda0ba60d, 21 Dec 2026). */}
              {card &&
                card.tokensNotRead !== undefined &&
                card.tokensNotRead !== 0 && (
                  <p className='mt-3 text-xs text-[#FBBF24]'>
                    {tokensNotReadLine(card.tokens.length, card.tokensNotRead)}
                  </p>
                )}

              {/* The same line as the safe's own page, before anyone funds it. */}
              {contract?.identity === 'other' && (
                <p className='mt-3 rounded-lg border border-[#F87171]/40 bg-[#F87171]/10 p-2 text-xs text-[#F87171]'>
                  {IDENTITY_LINE.other}
                </p>
              )}
              {/* What the API said since, not the kept card (PR #57 review). */}
              {contract?.identity === 'unverified' && card?.quorum != null && (
                <p className='mt-3 rounded-lg border border-[#FBBF24]/30 bg-[#FBBF24]/5 p-2 text-xs text-[#FBBF24]'>
                  {IDENTITY_LINE.unverified}
                </p>
              )}
              {(notRead || card?.quorum !== null) &&
                contract?.ownerAddress &&
                contract.ownerAddress !== safe.address && (
                  <p className='mt-3 rounded-lg border border-[#F87171]/40 bg-[#F87171]/10 p-2 text-xs text-[#F87171] [overflow-wrap:anywhere]'>
                    This safe is not in its own hands. Its owner can replace the
                    contract&apos;s code alone, without the board:{' '}
                    <span className='font-mono'>{contract.ownerAddress}</span>
                  </p>
                )}

              {unread.has(safe.address) && (
                <p className='mt-3 text-xs text-[#FBBF24]'>
                  Not read yet, trying again...
                </p>
              )}

              {/* What is waiting, and for whom: at a glance, without opening the safe. */}
              {card && card.quorum !== null ? (
                <dl className='mt-3 flex items-start justify-between gap-6 border-t border-[#2A2A32] pt-3 text-sm'>
                  <div>
                    <dt className='text-xs text-[#6B7280]'>Pending actions</dt>
                    <dd className='mt-1 flex flex-wrap items-baseline gap-x-2'>
                      {/* Orange while something still needs signatures, green when
                          all that is pending only waits to be carried out. */}
                      <span
                        className={
                          (card.pendingCount ?? 0) > (card.readyCount ?? 0)
                            ? 'font-semibold text-[#FF6E0A]'
                            : (card.pendingCount ?? 0) > 0
                              ? 'font-semibold text-[#4ADE80]'
                              : 'text-white'
                        }
                      >
                        {card.pendingCount ?? '...'}
                      </span>
                      {card.viewer === connected &&
                        isLoggedIn &&
                        (card.needsViewer ?? 0) > 0 && (
                          <span className='text-xs text-[#FF6E0A]'>
                            {card.needsViewer} need
                            {card.needsViewer === 1 ? 's' : ''} you
                          </span>
                        )}
                      {(card.readyCount ?? 0) > 0 && (
                        <span className='text-xs text-[#4ADE80]'>
                          {card.readyCount} ready to carry out
                        </span>
                      )}
                    </dd>
                  </div>
                  <div className='text-right'>
                    <dt className='text-xs text-[#6B7280]'>Proposed so far</dt>
                    <dd className='mt-1 text-white'>
                      {card.actionCount ?? '...'}
                    </dd>
                  </div>
                </dl>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className='mt-10 rounded-xl border border-[#2A2A32] bg-[#121218] p-5'>
        <h2 className='flex items-center text-sm font-semibold text-white'>
          Add a safe
          <Info text='The contract address of a multisig, starting with erd1qqq. Adding it only puts it in your list, it gives you no rights over it.' />
        </h2>
        <p className='mt-1 text-xs text-[#6B7280]'>
          Any MultiversX multisig address. It is kept in this browser only.
        </p>
        <div className='mt-4 flex flex-col gap-3 sm:flex-row'>
          <input
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            placeholder='Name'
            className='w-full rounded-lg border border-[#2A2A32] bg-[#0E0E12] px-3 py-2 text-sm text-white placeholder-[#4B5563] sm:w-48'
          />
          <input
            value={newAddress}
            onChange={(event) => setNewAddress(event.target.value)}
            placeholder='erd1...'
            className='w-full flex-1 rounded-lg border border-[#2A2A32] bg-[#0E0E12] px-3 py-2 font-mono text-sm text-white placeholder-[#4B5563]'
          />
          <Tip text='Puts this safe in your list. Watching costs nothing and gives you no rights over it.'>
            <button
              type='button'
              onClick={handleAdd}
              className='rounded-lg bg-[#FF6E0A] px-5 py-2 text-sm font-semibold text-black hover:bg-[#ff8534]'
            >
              Add
            </button>
          </Tip>
        </div>
        {error && <p className='mt-2 text-xs text-[#F87171]'>{error}</p>}
        {notice && !error && (
          <p className='mt-2 text-xs text-[#9AA0A6]'>{notice}</p>
        )}
      </div>

      <div className='mt-4 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#2A2A32] bg-[#121218] p-5'>
        <div>
          <h2 className='text-sm font-semibold text-white'>
            Create a new safe
          </h2>
          <p className='mt-1 text-xs text-[#6B7280]'>
            Choose the board and how many signatures it needs.
          </p>
        </div>
        <Link
          to='/create'
          className='rounded-lg border border-[#FF6E0A] px-5 py-2 text-sm font-semibold text-[#FF6E0A] hover:bg-[#FF6E0A] hover:text-black'
        >
          Create a safe
        </Link>
      </div>
    </div>
  );
};
