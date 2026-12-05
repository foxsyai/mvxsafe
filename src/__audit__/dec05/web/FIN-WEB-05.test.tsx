/**
 * FIN-WEB-05: the one-prompt rule can be got round inside the propose panel.
 *
 * The safe page lets one wallet prompt be open at a time: "Nothing else may
 * start meanwhile, or two transactions are built on one nonce" (WEB-08, then
 * BRW-02 for the handover and BRW-08 for a prompt abandoned with "start over"
 * that is answered late). The page keeps that rule for its own buttons. The
 * propose panel is told of a prompt only when the page's own buttons opened it
 * (`disabled={working !== 0 || handingOver || ...}`, without `proposing`), and
 * every form in it keeps a `busy` of its own:
 *
 *   - while the prompt of one form is open, the form on another tab ("Call a
 *     contract", "Upgrade a contract", the vesting forms, or back to the plain
 *     ones) is free, and its Propose opens a second prompt;
 *   - a form's prompt that was abandoned with "start over" and is answered
 *     later ends with `setBusy(false); onBusyChange(false)` whatever was
 *     opened since, which frees the form and every card under the newer
 *     prompt. BRW-08 fixed exactly this for Sign, Carry it out and the
 *     handover (promptRef), not for the forms.
 *
 * Run, from the app folder: npx jest src/__audit__/dec05/web/FIN-WEB-05.test.tsx
 */
import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { proposeCall, proposeSendEgld, signAction } from 'multisig/actions';
import { predictSafeAddress } from 'multisig/legacyCalls';
import {
  readContractInfo,
  readHistory,
  readOverview,
  readPendingActions,
  readUserRole
} from 'multisig/reads';
import { Safe } from 'pages/Safe/Safe';
import {
  contract,
  mockAccounts,
  mockCode,
  mockTrial
} from '../../../multisig/tests/contractsMock';
import { ALICE, BOB, CAROL, SAFE } from '../../display/fixtures';

// No request leaves: the audit's stand-in for the network, which also answers
// what the call form asks (who owns the contract, the call tried as the safe).
jest.mock(
  'multisig/network',
  () => require('../../../multisig/tests/contractsMock').contractsNetworkMock
);
jest.mock('lib', () => ({
  useGetIsLoggedIn: () => true,
  useGetAccount: () => ({
    address: require('../../display/fixtures').ALICE,
    nonce: 1
  })
}));
jest.mock('multisig/actions', () => ({
  signAction: jest.fn(),
  unsignAction: jest.fn(),
  performAction: jest.fn(),
  discardAction: jest.fn(),
  proposeSendEgld: jest.fn(),
  proposeSendToken: jest.fn(),
  proposeAddBoardMember: jest.fn(),
  proposeAddProposer: jest.fn(),
  proposeRemoveUser: jest.fn(),
  proposeChangeQuorum: jest.fn(),
  proposeCall: jest.fn(),
  handOverSafe: jest.fn()
}));
jest.mock('components/Address', () => ({
  AddressLine: ({ address }: { address: string }) => <span>{address}</span>
}));
jest.mock('multisig/reads', () => ({
  ...jest.requireActual('multisig/reads'),
  readOverview: jest.fn(),
  readPendingActions: jest.fn(),
  readHistory: jest.fn(),
  readUserRole: jest.fn(),
  readContractInfo: jest.fn()
}));

/** A contract the safe owns: what "Call a contract" is for. */
const OWNED = predictSafeAddress(CAROL, 40);

const overview = {
  address: SAFE,
  egld: 5,
  egldRaw: '5000000000000000000',
  egldPrice: 4,
  worthUsd: 20,
  tokens: [],
  nftCount: 0,
  quorum: 2,
  boardMembers: [ALICE, BOB],
  proposers: [],
  proposerCount: 0,
  actionCount: 2,
  pendingCount: 1
};
const action = {
  actionId: 2,
  description: 'Send 0.1 EGLD to someone',
  signerCount: 0,
  signers: [],
  formerSigners: [],
  quorumReached: false
};

/** Every wallet prompt the page has opened, answered by hand. */
interface Prompt {
  what: string;
  open: boolean;
  reject: (reason: unknown) => void;
}
let prompts: Prompt[] = [];
const wallet = (what: string) => () =>
  new Promise((_resolve, reject) => {
    const prompt: Prompt = {
      what,
      open: true,
      reject: (reason) => {
        prompt.open = false;
        reject(reason);
      }
    };
    prompts.push(prompt);
  });
const openPrompts = () =>
  prompts.filter((prompt) => prompt.open).map((prompt) => prompt.what);

let quiet: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  prompts = [];
  mockAccounts[OWNED] = contract({ owner: SAFE, hash: mockCode('owned') });
  mockTrial.answer = async () => ({ gasLimit: 3800000 });
  (readOverview as jest.Mock).mockReset().mockResolvedValue(overview);
  (readPendingActions as jest.Mock).mockReset().mockResolvedValue([action]);
  (readHistory as jest.Mock).mockReset().mockResolvedValue([]);
  (readUserRole as jest.Mock).mockReset().mockResolvedValue('BoardMember');
  (readContractInfo as jest.Mock).mockReset().mockResolvedValue({
    ownerAddress: SAFE,
    codeHash: '9WWFKcUczCmF6LKXc3TJCUF+0H77krHer4ABN/XCWGE=',
    exists: true
  });
  (proposeSendEgld as jest.Mock)
    .mockReset()
    .mockImplementation(wallet('propose: send EGLD'));
  (proposeCall as jest.Mock)
    .mockReset()
    .mockImplementation(wallet('propose: call a contract'));
  (signAction as jest.Mock).mockReset().mockImplementation(wallet('sign #2'));
});
afterEach(() => {
  quiet.mockRestore();
  jest.useRealTimers();
});

const wait = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });

const open = async () => {
  render(
    <MemoryRouter initialEntries={[`/safe/${SAFE}`]}>
      <Routes>
        <Route path='/safe/:address' element={<Safe />} />
      </Routes>
    </MemoryRouter>
  );
  await screen.findByText(/a board member here/);
};

/** Fills "Send EGLD" and presses Propose: the wallet is asked. */
const proposeEgld = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Send EGLD' }));
  fireEvent.change(screen.getByPlaceholderText('erd1...'), {
    target: { value: BOB }
  });
  fireEvent.change(screen.getByPlaceholderText('0.00'), {
    target: { value: '0.5' }
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Propose' }));
  });
};

/**
 * The visitor goes to "Call a contract", fills it in for a contract the safe
 * owns and presses Propose: as far as the page lets them.
 */
const tryCall = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Call a contract' }));
  const contractField = screen.queryByPlaceholderText(
    'erd1qqqqqqqqqqqqqpgq...'
  );
  if (!contractField) return;
  fireEvent.change(contractField, { target: { value: OWNED } });
  fireEvent.change(screen.getByPlaceholderText('setFee'), {
    target: { value: 'pause' }
  });
  // The form tries the call as the safe a moment after the typing stops.
  await wait(1500);
  await wait(100);
  const propose = screen.queryByRole('button', { name: 'Propose' });
  if (propose) {
    await act(async () => {
      fireEvent.click(propose);
    });
  }
};

describe('control: one wallet prompt at a time, as the page keeps it today', () => {
  test('with no prompt open, the call form asks the wallet once', async () => {
    await open();
    await tryCall();
    // Tried as the safe, found good, proposed.
    expect(screen.getByText(/it works and needs/)).toBeInTheDocument();
    expect(openPrompts()).toEqual(['propose: call a contract']);
  });

  test('while a proposal waits for the wallet, the card and the plain forms are held (WEB-08)', async () => {
    await open();
    await proposeEgld();
    expect(openPrompts()).toEqual(['propose: send EGLD']);
    expect(screen.getByRole('button', { name: 'Sign' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Sign' }));
    // Another plain form: the same button, still waiting.
    fireEvent.click(screen.getByRole('button', { name: 'Change quorum' }));
    expect(
      screen.getByRole('button', { name: 'Waiting for your wallet...' })
    ).toBeDisabled();
    expect(openPrompts()).toEqual(['propose: send EGLD']);
  });
});

describe('a second prompt while one is open', () => {
  test('the call form does not open one while the Send EGLD prompt is open', async () => {
    await open();
    await proposeEgld();
    expect(openPrompts()).toEqual(['propose: send EGLD']);

    // The visitor moves to another tab of the same panel and fills it in.
    await tryCall();
    // One prompt, the first: nothing else was put in front of the wallet.
    expect(openPrompts()).toEqual(['propose: send EGLD']);
  });

  test('a form prompt given up with "start over" and answered late does not free the page under a newer one (BRW-08, for the forms)', async () => {
    await open();
    // The wallet never answers; after 25 s the form offers a way out.
    await proposeEgld();
    await wait(25_000);
    fireEvent.click(screen.getByRole('button', { name: 'start over' }));

    // The visitor proposes again: that prompt is the open one now.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Propose' }));
    });
    expect(proposeSendEgld).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Sign' })).toBeDisabled();

    // The first, abandoned prompt is answered at last: refused in the wallet.
    await act(async () => {
      prompts[0].reject(new Error('User rejected the request'));
    });
    await wait(100);
    expect(openPrompts()).toEqual(['propose: send EGLD']);

    // The second prompt is still open, so nothing else may start.
    const sign = screen.getByRole('button', { name: 'Sign' });
    await act(async () => {
      fireEvent.click(sign);
    });
    expect(openPrompts()).toEqual(['propose: send EGLD']);
    expect(sign).toBeDisabled();
  });
});
