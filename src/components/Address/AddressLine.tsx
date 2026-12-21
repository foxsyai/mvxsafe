import { MouseEvent, useEffect, useState } from 'react';
import {
  getLabel,
  isImported,
  labelInUse,
  readHerotag,
  setLabel
} from 'multisig/addressBook';
import { explorerUrl } from 'multisig/network';
import { shortAddress } from 'multisig/reads';

// An address you can read, name, copy and open in the explorer.
//
// What is shown, in order: the name you gave it, the account's herotag if it has
// one, otherwise the shortened address. The full address is always what gets
// copied and always what the explorer link points at, so a name never hides
// what the thing really is.
interface AddressLineProps {
  address: string;
  /** Show the whole address rather than the shortened form. */
  short?: boolean;
  /**
   * Offer the pencil that sets a name. Off where it would clutter; a line that
   * shows a name always offers it, to change or remove that name.
   */
  nameable?: boolean;
  className?: string;
}

/** A smart contract address starts with eight zero bytes. */
const isContract = (address: string) => address.startsWith('erd1qqqqqqqqqqqq');

export const AddressLine = ({
  address,
  short = true,
  nameable = false,
  className = ''
}: AddressLineProps) => {
  const [copied, setCopied] = useState(false);
  const [label, setLocalLabel] = useState(() => getLabel(address));
  // The name came from an import file: said beside it (X-6338117a26).
  const [imported, setImported] = useState(() => isImported(address));
  const [herotag, setHerotag] = useState('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  // Why the name typed was not saved: its shape, or another address has it.
  const [refused, setRefused] = useState<'' | 'shape' | 'taken'>('');

  // One line can be given another address, as the banner naming a safe's
  // owner is when the owner changes: nothing of the address before stays, not
  // its name, its herotag, or a name half typed for it (FIN-WEB-04, 5 Dec
  // 2026). Reset during the render, before anything is shown for the new one.
  const [shownFor, setShownFor] = useState(address);
  if (shownFor !== address) {
    setShownFor(address);
    setLocalLabel(getLabel(address));
    setImported(isImported(address));
    setHerotag('');
    setEditing(false);
    setDraft('');
    setRefused('');
    setCopied(false);
  }

  // A name typed in one place should appear everywhere it is shown.
  useEffect(() => {
    const refresh = () => {
      setLocalLabel(getLabel(address));
      setImported(isImported(address));
    };
    window.addEventListener('mvxsafe:labels', refresh);
    return () => window.removeEventListener('mvxsafe:labels', refresh);
  }, [address]);

  useEffect(() => {
    let cancelled = false;
    // Contracts, safes included, practically never have a herotag; asking for
    // every safe on the list only slowed it down.
    if (!label && !isContract(address)) {
      readHerotag(address).then((name) => {
        if (!cancelled) setHerotag(name);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [address, label]);

  const copy = async (event: MouseEvent) => {
    // The card around this is often a link. Copying is not opening it.
    event.stopPropagation();
    event.preventDefault();
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard refused, for example without https. The explorer link works.
    }
  };

  const save = () => {
    const taken = labelInUse(address, draft);
    const stored = setLabel(address, draft);
    // A name that looks like an address, mixes alphabets or is already
    // another address's is not saved; say so, instead of silently dropping
    // what was typed.
    if (draft.trim() && !stored) {
      setRefused(taken ? 'taken' : 'shape');
      return;
    }
    setLocalLabel(stored);
    setImported(isImported(address));
    setRefused('');
    setEditing(false);
  };

  const shown =
    label || herotag || (short ? shortAddress(address, 10, 6) : address);

  if (editing) {
    return (
      <span
        className={`inline-flex items-center gap-2 ${className}`}
        onClick={(event) => event.stopPropagation()}
        // The line can sit in a card that opens on Enter or Space: typing a
        // name is not opening it.
        onKeyDown={(event) => event.stopPropagation()}
      >
        <input
          autoFocus
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setRefused('');
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') save();
            if (event.key === 'Escape') setEditing(false);
          }}
          placeholder='A name for this address'
          className='w-48 rounded border border-[#2A2A32] bg-[#0E0E12] px-2 py-1 text-xs text-white placeholder-[#4B5563]'
        />
        <button type='button' onClick={save} className='text-xs text-[#FF6E0A]'>
          save
        </button>
        <button
          type='button'
          onClick={() => {
            setEditing(false);
            setRefused('');
          }}
          className='text-xs text-[#6B7280] hover:text-white'
        >
          cancel
        </button>
        {refused && (
          <span role='alert' className='text-xs text-[#F87171]'>
            {refused === 'taken'
              ? 'Not saved: another address already has this name.'
              : 'Not saved: a name cannot look like an address or mix alphabets in one word.'}
          </span>
        )}
      </span>
    );
  }

  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <a
        href={`${explorerUrl}/accounts/${address}`}
        target='_blank'
        rel='noreferrer'
        onClick={(event) => event.stopPropagation()}
        title={address}
        // A full address is one 62-character word: on a phone it has to be
        // allowed to wrap, or the whole page scrolls sideways (REV-02).
        className={`${label || herotag ? '' : 'font-mono '}hover:text-[#FF6E0A]${short ? '' : ' min-w-0 break-all'}`}
      >
        {shown}
      </a>

      {label && imported && (
        <span
          title='This name came from an imported file, not from you. Saving it as your own name takes this mark away.'
          className='rounded bg-[#FBBF24]/10 px-1.5 py-0.5 text-[10px] text-[#FBBF24]'
        >
          imported
        </span>
      )}

      {herotag && !label && (
        <span className='rounded bg-[#2A2A32] px-1.5 py-0.5 text-[10px] text-[#9AA0A6]'>
          herotag
        </span>
      )}

      <button
        type='button'
        onClick={copy}
        title='Copy the full address'
        aria-label='Copy the full address'
        className='text-[#6B7280] hover:text-[#FF6E0A]'
      >
        {copied ? (
          <svg
            width='14'
            height='14'
            viewBox='0 0 24 24'
            fill='none'
            aria-hidden
          >
            <path
              d='M5 13l4 4L19 7'
              stroke='currentColor'
              strokeWidth='2'
              strokeLinecap='round'
              strokeLinejoin='round'
            />
          </svg>
        ) : (
          <svg
            width='14'
            height='14'
            viewBox='0 0 24 24'
            fill='none'
            aria-hidden
          >
            <rect
              x='9'
              y='9'
              width='11'
              height='11'
              rx='2'
              stroke='currentColor'
              strokeWidth='1.8'
            />
            <path
              d='M5 15V5a2 2 0 0 1 2-2h10'
              stroke='currentColor'
              strokeWidth='1.8'
              strokeLinecap='round'
            />
          </svg>
        )}
      </button>

      {/* Wherever a name is shown, it can be changed or removed there: a
          false one from an import file stayed for good on the lines that
          offer no pencil, such as a safe's owner or the history
          (X-67e7fcbcf1, 21 Dec 2026). */}
      {(nameable || Boolean(label)) && (
        <button
          type='button'
          onClick={(event) => {
            event.stopPropagation();
            event.preventDefault();
            setDraft(label);
            setEditing(true);
          }}
          title={label ? 'Change this name' : 'Give this address a name'}
          aria-label={label ? 'Change this name' : 'Give this address a name'}
          className='text-[#6B7280] hover:text-[#FF6E0A]'
        >
          <svg
            width='13'
            height='13'
            viewBox='0 0 24 24'
            fill='none'
            aria-hidden
          >
            <path
              d='M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z'
              stroke='currentColor'
              strokeWidth='1.8'
              strokeLinejoin='round'
            />
          </svg>
        </button>
      )}
    </span>
  );
};
