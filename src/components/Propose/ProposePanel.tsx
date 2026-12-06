import { useEffect, useState } from 'react';
import { Info, Tip } from 'components/Info';
import {
  proposeAddBoardMember,
  proposeAddProposer,
  proposeChangeQuorum,
  proposeRemoveUser,
  proposeSendEgld,
  proposeSendToken,
  Signer
} from 'multisig/actions';
import { formatUnits } from 'multisig/describe';
import {
  normalizeBech32,
  parseAddress,
  toRawAmount
} from 'multisig/legacyCalls';
import { isAccountAddress } from 'multisig/newSafe';
import {
  membershipNote,
  membershipProblem,
  TokenBalance,
  tokensNotReadLine
} from 'multisig/reads';
import { pinnedMvxvest } from 'multisig/vestingReads';
import { explainWalletFailure } from 'multisig/walletFailure';
import { CallForm } from './CallForm';
import { CancelVestingForm } from './CancelVestingForm';
import { usePromptGate } from './shared';
import { UpgradeForm } from './UpgradeForm';
import { VestingForm } from './VestingForm';

/** A problem with what was typed, found before the wallet was asked anything. */
class FormError extends Error {}

// Proposing changes nothing on its own: it puts a request in front of the board,
// which then has to reach the quorum. Every field here ends up in the action
// description the other signers read, so the wording of the form matters.

type Kind =
  | 'token'
  | 'egld'
  | 'addBoard'
  | 'addProposer'
  | 'remove'
  | 'quorum'
  | 'call'
  | 'upgrade'
  | 'vest'
  | 'vestCancel';

const TABS: { kind: Kind; label: string }[] = [
  { kind: 'token', label: 'Send tokens' },
  { kind: 'egld', label: 'Send EGLD' },
  { kind: 'addBoard', label: 'Add board member' },
  { kind: 'addProposer', label: 'Add proposer' },
  { kind: 'remove', label: 'Remove member' },
  { kind: 'quorum', label: 'Change quorum' },
  { kind: 'call', label: 'Call a contract' },
  { kind: 'upgrade', label: 'Upgrade a contract' },
  { kind: 'vest', label: 'Create vestings' },
  { kind: 'vestCancel', label: 'Cancel a vesting' }
];

/** The kinds with a form of their own, and their own checks. */
const OWN_FORM = new Set<Kind>(['call', 'upgrade', 'vest', 'vestCancel']);

// One sentence per kind of action, shown next to the form rather than in a
// manual nobody opens.
const EXPLAIN: Record<Kind, string> = {
  token:
    'Send a token the safe holds to any address. The board has to approve it before anything moves.',
  egld: 'Send EGLD, the network coin, rather than a token.',
  addBoard:
    'A board member can propose actions, sign them and carry them out. Adding one is itself an action the board has to approve.',
  addProposer:
    'A proposer can only suggest actions, never approve them. Useful for someone who prepares payments while the board keeps the say over them.',
  remove:
    "Take a board member or a proposer out. Needs the board's approval like anything else.",
  quorum:
    'How many signatures an action needs. Raising it makes the safe stricter, lowering it makes it easier to use. It can never be higher than the number of board members.',
  call: 'Have the safe call a function of a contract, typically one it owns: set a fee, pause, unpause. The call is tried as the safe would send it before it can be proposed.',
  upgrade:
    "Replace the code of a contract the safe owns with the code of a source contract in the safe's shard. Its address and storage stay; only the code changes.",
  vest: "Have the safe create vestings on mvxvest itself: it pays the whole batch at once and becomes the creator, so it holds the cancel keys and gets back whatever a cancel returns. No token passes through anyone's own wallet.",
  vestCancel:
    "Stop a vesting the safe created, with the cancel key it holds. What has vested stays the beneficiary's to claim; what has not comes back to the safe."
};

const input =
  'w-full rounded-lg border border-[#2A2A32] bg-[#0E0E12] px-3 py-2 text-sm text-white placeholder-[#4B5563]';
const field = 'mt-3';
const hint = 'mt-1 text-xs text-[#6B7280]';

/** From how many tokens the Send form offers a search box. */
const SEARCH_FROM = 10;

interface ProposePanelProps {
  safe: string;
  signer: Signer;
  tokens: TokenBalance[];
  /** How many tokens lie past where the read stopped, null when the API would not say. */
  tokensNotRead?: number | null;
  boardSize: number;
  /** After every attempt that reached the wallet, success or not. */
  /** After any attempt the wallet saw; `sent` when it reached the network. */
  onProposed: (sent: boolean) => void;
  /** The safe's EGLD in base units; an EGLD proposal above it is refused. */
  egldBalance?: string;
  /** True while another wallet prompt is open on the page. */
  disabled?: boolean;
  /** Tells the page when this form is waiting for the wallet. */
  onBusyChange?: (busy: boolean) => void;
  /** Said under the button while it is disabled. */
  disabledReason?: string;
  /** Today's board, proposers and quorum, to say what a change would do. */
  boardMembers?: string[];
  proposers?: string[];
  quorum?: number | null;
}

export const ProposePanel = ({
  safe,
  signer,
  tokens,
  tokensNotRead = 0,
  boardSize,
  onProposed,
  egldBalance,
  disabled = false,
  onBusyChange,
  disabledReason,
  boardMembers = [],
  proposers = [],
  quorum: currentQuorum = null
}: ProposePanelProps) => {
  const [kind, setKind] = useState<Kind>('token');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [tokenId, setTokenId] = useState(tokens[0]?.identifier ?? '');
  const [tokenSearch, setTokenSearch] = useState('');
  const [quorum, setQuorum] = useState('');
  const [busy, setBusy] = useState(false);
  const [stuck, setStuck] = useState(false);
  // One wallet prompt at a time for the panel and every form in it: the page
  // hears of each through onBusyChange (FIN-WEB-05).
  const gate = usePromptGate(onBusyChange);
  const [error, setError] = useState('');

  // An xPortal request dismissed on the phone never comes back as a refusal, so
  // the button would say "Waiting for your wallet" until the page is reloaded.
  // After a while the panel offers a way out, without claiming anything about
  // what the wallet did (6 Oct 2026).
  useEffect(() => {
    if (!busy) {
      setStuck(false);
      return;
    }
    const timer = setTimeout(() => setStuck(true), 25000);
    return () => clearTimeout(timer);
  }, [busy]);

  const token = tokens.find((candidate) => candidate.identifier === tokenId);
  // Anyone can send a safe tokens, so the list can be long. What is chosen stays
  // among the options: without it the select would show one token and hold another.
  const search = tokenSearch.trim().toLowerCase();
  const offeredTokens = search
    ? tokens.filter(
        (candidate) =>
          candidate === token ||
          candidate.identifier.toLowerCase().includes(search)
      )
    : tokens;

  const submit = async () => {
    setError('');
    // What can be checked without the wallet is checked first, and said plainly.
    try {
      if (kind !== 'quorum')
        parseAddress(
          to,
          kind === 'token' || kind === 'egld' ? 'recipient' : 'address'
        );
      if (kind === 'egld') toRawAmount(amount, 18);
      if (kind === 'token' && token) toRawAmount(amount, token.decimals);
      // A membership change that does nothing, or that the contract would
      // refuse, is refused here, like a wrong address.
      const name = ACTION_NAME[kind];
      if (name && kind !== 'quorum') {
        const problem = membershipProblem(
          { name, fields: [to.trim()] },
          { quorum: currentQuorum, boardMembers, proposers }
        );
        if (problem) throw new Error(problem);
      }
    } catch (failure: unknown) {
      setError((failure as Error).message);
      return;
    }
    if (disabled) return;
    const mine = gate.open();
    if (!mine) return;
    setBusy(true);
    let reachedWallet = false;
    let sent = false;
    try {
      switch (kind) {
        case 'token': {
          if (!token) throw new FormError('Choose a token.');
          // Checked here, before the wallet opens: a transfer the safe cannot pay
          // is accepted, signed by the board, and then either consumed with
          // nothing moved or stuck failing at every "Carry it out" (TX-07).
          const raw = toRawAmount(amount, token.decimals);
          if (raw > BigInt(token.balance || '0')) {
            throw new FormError(
              `The safe holds ${token.amount.toLocaleString('en-US')} ${token.identifier}, less than that.`
            );
          }
          reachedWallet = true;
          await proposeSendToken(
            signer,
            safe,
            to,
            token.identifier,
            amount,
            token.decimals
          );
          break;
        }
        case 'egld': {
          // Same rule as tokens (TX-07): the safe cannot send what it does not
          // hold, and finding out at "Carry it out" costs every signer a fee.
          if (
            egldBalance !== undefined &&
            toRawAmount(amount, 18) > BigInt(egldBalance || '0')
          ) {
            throw new FormError(
              `The safe holds ${formatUnits(BigInt(egldBalance || '0'), 18)} EGLD, less than that.`
            );
          }
          reachedWallet = true;
          await proposeSendEgld(signer, safe, to, amount);
          break;
        }
        case 'addBoard':
          reachedWallet = true;
          await proposeAddBoardMember(signer, safe, to);
          break;
        case 'addProposer':
          reachedWallet = true;
          await proposeAddProposer(signer, safe, to);
          break;
        case 'remove':
          reachedWallet = true;
          await proposeRemoveUser(signer, safe, to);
          break;
        case 'quorum': {
          const value = Number(quorum);
          if (!Number.isInteger(value) || value < 1 || value > boardSize) {
            throw new FormError(
              `The quorum has to be a whole number between 1 and ${boardSize}.`
            );
          }
          reachedWallet = true;
          await proposeChangeQuorum(signer, safe, value);
          break;
        }
      }
      sent = true;
      setTo('');
      setAmount('');
      setQuorum('');
    } catch (failure: unknown) {
      if (!gate.newerOpen(mine)) {
        setError(
          failure instanceof FormError
            ? failure.message
            : explainWalletFailure(failure, 'The proposal')
        );
      }
    }
    if (gate.isMine(mine)) setBusy(false);
    gate.close(mine);
    // Read the chain again after any attempt the wallet saw: a proposal whose
    // answer was lost may be on chain, and proposing it again would put a
    // second identical action in front of the board (web audit WEB-07).
    if (reachedWallet) onProposed(sent);
  };

  // What the change would do, said while typing, in the words the signers
  // will read: one role per address, and quorums that refuse or lock.
  const ACTION_NAME: Partial<Record<Kind, string>> = {
    addBoard: 'AddBoardMember',
    addProposer: 'AddProposer',
    remove: 'RemoveUser',
    quorum: 'ChangeQuorum'
  };
  const changeNote = (() => {
    const name = ACTION_NAME[kind];
    if (!name) return '';
    const subject = kind === 'quorum' ? Number(quorum) : to.trim();
    if (
      kind === 'quorum'
        ? !Number.isInteger(subject) || !quorum
        : !isAccountAddress(String(subject))
    ) {
      return '';
    }
    const note = membershipNote(
      { name, fields: [subject] },
      { quorum: currentQuorum, boardMembers, proposers },
      safe
    );
    return note.replace(/^ \(/, '').replace(/\)$/, '');
  })();
  const noteIsWarning =
    /refuse|lock|every action|changes nothing|contract|THIS SAFE/.test(
      changeNote
    );

  const needsAddress = kind !== 'quorum';
  const needsAmount = kind === 'token' || kind === 'egld';

  return (
    <section className='mt-8 rounded-xl border border-[#2A2A32] bg-[#121218] p-5'>
      <h2 className='flex items-center text-lg font-semibold text-white'>
        Propose an action
        <Info text='Proposing puts a request in front of the board. It costs a small network fee and changes nothing on its own.' />
      </h2>
      <p className={hint}>
        Nothing moves until the signatures reach the quorum and somebody carries
        it out.
      </p>

      <div className='mt-4 flex flex-wrap gap-2'>
        {TABS.filter(
          (tab) =>
            (tab.kind !== 'vest' && tab.kind !== 'vestCancel') ||
            pinnedMvxvest()
        ).map((tab) => (
          <Tip key={tab.kind} text={EXPLAIN[tab.kind]}>
            <button
              type='button'
              // A form with a prompt open stays on the page, with its
              // "start over" (FIN-WEB-05).
              disabled={gate.prompting}
              onClick={() => setKind(tab.kind)}
              className={
                kind === tab.kind
                  ? 'rounded-lg bg-[#FF6E0A] px-3 py-1.5 text-xs font-semibold text-black'
                  : 'rounded-lg border border-[#2A2A32] px-3 py-1.5 text-xs text-[#9AA0A6] hover:border-[#FF6E0A] hover:text-white'
              }
            >
              {tab.label}
            </button>
          </Tip>
        ))}
      </div>

      <p className='mt-4 rounded-lg border border-[#2A2A32] bg-[#0E0E12] p-3 text-xs leading-relaxed text-[#9AA0A6]'>
        {EXPLAIN[kind]}
      </p>

      {/* Vestings, a call and an upgrade have forms of their own, with their own checks. */}
      {kind === 'vest' && (
        <VestingForm
          safe={safe}
          signer={signer}
          tokens={tokens}
          disabled={disabled}
          disabledReason={disabledReason}
          prompt={gate}
          onProposed={onProposed}
        />
      )}
      {kind === 'vestCancel' && (
        <CancelVestingForm
          safe={safe}
          signer={signer}
          disabled={disabled}
          disabledReason={disabledReason}
          prompt={gate}
          onProposed={onProposed}
        />
      )}
      {(kind === 'call' || kind === 'upgrade') &&
        (kind === 'call' ? (
          <CallForm
            safe={safe}
            signer={signer}
            disabled={disabled}
            disabledReason={disabledReason}
            prompt={gate}
            onProposed={onProposed}
          />
        ) : (
          <UpgradeForm
            safe={safe}
            signer={signer}
            disabled={disabled}
            disabledReason={disabledReason}
            prompt={gate}
            onProposed={onProposed}
          />
        ))}

      {!OWN_FORM.has(kind) && (
        <>
          {kind === 'token' && (
            <div className={field}>
              <label className='text-xs text-[#6B7280]'>Token</label>
              {tokens.length > SEARCH_FROM && (
                <input
                  value={tokenSearch}
                  onChange={(event) => setTokenSearch(event.target.value)}
                  placeholder={`Search the ${tokens.length} tokens, by identifier`}
                  aria-label='Search the tokens'
                  className={`${input} mb-2`}
                />
              )}
              <select
                value={tokenId}
                onChange={(event) => setTokenId(event.target.value)}
                className={input}
              >
                {tokens.length === 0 && (
                  <option value=''>This safe holds no tokens</option>
                )}
                {/* The choice matches no token (it left the list, or the list
                    came after): say so. React would show the first token while
                    the form held none (backlog of the 21 Oct audit). */}
                {tokens.length > 0 && !token && (
                  <option value=''>Choose a token</option>
                )}
                {offeredTokens.map((candidate) => (
                  <option
                    key={candidate.identifier}
                    value={candidate.identifier}
                  >
                    {/* The identifier, not the ticker: two tokens can share a ticker. */}
                    {candidate.identifier} (
                    {candidate.amount.toLocaleString('en-US')})
                  </option>
                ))}
              </select>
              {tokensNotRead !== 0 && (
                <p className='mt-1 text-xs text-[#FBBF24]'>
                  {tokensNotReadLine(tokens.length, tokensNotRead)}
                </p>
              )}
            </div>
          )}

          {needsAddress && (
            <div className={field}>
              <label className='flex items-center text-xs text-[#6B7280]'>
                {kind === 'addBoard' || kind === 'addProposer'
                  ? 'Address to add'
                  : kind === 'remove'
                    ? 'Address to remove'
                    : 'Recipient'}
                <Info text='A MultiversX address, starting with erd1. Check it twice: the board approves exactly what is written here.' />
              </label>
              <input
                value={to}
                onChange={(event) => setTo(normalizeBech32(event.target.value))}
                placeholder='erd1...'
                className={`${input} font-mono`}
              />
            </div>
          )}

          {needsAmount && (
            <div className={field}>
              <label className='flex items-center text-xs text-[#6B7280]'>
                Amount
                <Info text='Written the way you would say it, for example 1500.5. The decimals are handled for you.' />
              </label>
              <input
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                placeholder='0.00'
                className={input}
              />
            </div>
          )}

          {kind === 'quorum' && (
            <div className={field}>
              <label className='flex items-center text-xs text-[#6B7280]'>
                New quorum
                <Info text='The number of signatures every future action will need.' />
              </label>
              <input
                value={quorum}
                onChange={(event) => setQuorum(event.target.value)}
                placeholder={String(boardSize)}
                className={input}
              />
              <p className={hint}>
                How many signatures an action needs. The board has {boardSize}{' '}
                members.
              </p>
            </div>
          )}

          {changeNote && (
            <p
              className={`mt-3 rounded-lg px-3 py-2 text-xs ${
                noteIsWarning
                  ? 'border border-[#FBBF24]/30 bg-[#FBBF24]/5 text-[#FBBF24]'
                  : 'border border-[#2A2A32] text-[#9AA0A6]'
              }`}
            >
              {changeNote.charAt(0).toUpperCase() + changeNote.slice(1)}.
            </p>
          )}

          {error && <p className='mt-3 text-xs text-[#F87171]'>{error}</p>}

          <div className='mt-4'>
            <Tip text='Puts the request in front of the board. Your wallet will ask you to sign this proposal, which costs a small network fee and moves nothing by itself.'>
              <button
                type='button'
                disabled={busy || disabled || gate.prompting}
                onClick={submit}
                className='rounded-lg bg-[#FF6E0A] px-5 py-2 text-sm font-semibold text-black hover:bg-[#ff8534] disabled:opacity-50'
              >
                {busy ? 'Waiting for your wallet...' : 'Propose'}
              </button>
            </Tip>
            {disabled && !busy && disabledReason && (
              <p className={hint}>{disabledReason}</p>
            )}
            {busy && stuck && (
              <p className='mt-3 text-xs text-[#6B7280]'>
                Your wallet has not answered. If you dismissed the request,{' '}
                <button
                  type='button'
                  onClick={() => {
                    // The whole page waits on this form, not only the form
                    // (web audit BRW-09), and an answer that comes later
                    // frees nothing (FIN-WEB-05).
                    setBusy(false);
                    gate.giveUp();
                  }}
                  className='text-[#FF6E0A] hover:underline'
                >
                  start over
                </button>
                . If you did sign it, it is on its way and will appear above by
                itself.
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
};
