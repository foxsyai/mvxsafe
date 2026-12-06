/**
 * FIN-WEB-04: an address line keeps the name of the address it showed before.
 *
 * AddressLine (src/components/Address/AddressLine.tsx) reads the name of its
 * address once, when it is first shown, and again only when a name is typed
 * somewhere. Given another address, it goes on showing the first one's name
 * (and the first one's herotag, when the new address is a contract and no
 * herotag is read for it). The header's AccountName has the missing lines.
 *
 * Almost every line on the pages is made anew for its address. One is not: the
 * red banner of a safe that is not in its own hands, "Its owner can replace
 * the contract's code alone, without the board:", followed by the owner. When
 * the owner changes while the page is open (the owner hands the safe to
 * someone else instead of to itself), the page reads the new owner, the link
 * and the copy button are the new owner's, and the name on the banner is still
 * the old owner's.
 *
 * Run, from the app folder: npx jest src/__audit__/dec05/web/FIN-WEB-04.test.tsx
 */
import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor
} from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AddressLine } from 'components/Address';
import { readHerotag, setLabel } from 'multisig/addressBook';
import {
  readContractInfo,
  readHistory,
  readOverview,
  readPendingActions,
  readUserRole
} from 'multisig/reads';
import { Safe } from 'pages/Safe/Safe';

const SAFE = 'erd1qqqqqqqqqqqqqpgq4a8ursp5sf376rpqecz89p56pzjh9cv76qlsljglrq';
const FIRST_OWNER =
  'erd1v6zzkkmhhq9vrtyedy0xwmzdnme8tzj5pvcvlnrys87zmkunxezsvh4kq3';
const NEXT_OWNER =
  'erd1cus9zpgyg8ztpvr48j8w8lqack3u7gtlnxlum22cdl0k0vfwm3eq54npug';
const A_CONTRACT =
  'erd1qqqqqqqqqqqqqpgqlwavx7tm30262mt7jhwu8qmwaj0z2yzpxezshvnjyy';
const MEMBER = 'erd1ydw9sph9z0cxggqtvwr59y27g5uw7atvdg03pec3tyyj9uafaujqsx035a';

jest.mock('lib', () => ({
  useGetIsLoggedIn: () => false,
  useGetAccount: () => ({ address: '', nonce: 0 })
}));
// The names are the real ones; only the herotag read, a request, is replaced.
jest.mock('multisig/addressBook', () => ({
  ...jest.requireActual('multisig/addressBook'),
  readHerotag: jest.fn()
}));
jest.mock('multisig/reads', () => ({
  ...jest.requireActual('multisig/reads'),
  readOverview: jest.fn(),
  readPendingActions: jest.fn(),
  readHistory: jest.fn(),
  readUserRole: jest.fn(),
  readContractInfo: jest.fn()
}));

const ownedBy = (ownerAddress: string) => ({
  ownerAddress,
  // The multisig mvxsafe knows, as the earlier page tests give it.
  codeHash: '9WWFKcUczCmF6LKXc3TJCUF+0H77krHer4ABN/XCWGE=',
  exists: true
});

let quiet: jest.SpyInstance;
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  (readHerotag as jest.Mock).mockReset().mockResolvedValue('');
  (readOverview as jest.Mock).mockReset().mockResolvedValue({
    address: SAFE,
    egld: 1,
    egldRaw: '1000000000000000000',
    egldPrice: 4,
    worthUsd: 4,
    tokens: [],
    nftCount: 0,
    quorum: 1,
    boardMembers: [MEMBER],
    proposers: [],
    proposerCount: 0,
    actionCount: 0,
    pendingCount: 0
  });
  (readPendingActions as jest.Mock).mockReset().mockResolvedValue([]);
  (readHistory as jest.Mock).mockReset().mockResolvedValue([]);
  (readUserRole as jest.Mock).mockReset().mockResolvedValue('None');
  (readContractInfo as jest.Mock).mockReset();
});
afterEach(() => quiet.mockRestore());

/** The line as a visitor reads it, and the address its link points at. */
const line = (container: HTMLElement) => {
  const link = container.querySelector('a') as HTMLAnchorElement;
  return { shows: link.textContent, isFor: link.getAttribute('title') };
};

describe('one line, given another address', () => {
  test('control: a line made for an address shows that address, or its name', async () => {
    setLabel(FIRST_OWNER, 'Deployer');
    const first = render(<AddressLine address={FIRST_OWNER} short={false} />);
    expect(line(first.container)).toEqual({
      shows: 'Deployer',
      isFor: FIRST_OWNER
    });
    first.unmount();
    const next = render(<AddressLine address={NEXT_OWNER} short={false} />);
    await act(async () => undefined);
    expect(line(next.container)).toEqual({
      shows: NEXT_OWNER,
      isFor: NEXT_OWNER
    });
  });

  test('it does not keep the name of the first', async () => {
    setLabel(FIRST_OWNER, 'Deployer');
    const view = render(<AddressLine address={FIRST_OWNER} short={false} />);
    view.rerender(<AddressLine address={NEXT_OWNER} short={false} />);
    await act(async () => undefined);
    expect(line(view.container)).toEqual({
      shows: NEXT_OWNER,
      isFor: NEXT_OWNER
    });
  });

  test('nor the herotag of the first', async () => {
    (readHerotag as jest.Mock).mockImplementation(async (address: string) =>
      address === FIRST_OWNER ? 'firstowner' : ''
    );
    const view = render(<AddressLine address={FIRST_OWNER} short={false} />);
    await waitFor(() => expect(line(view.container).shows).toBe('firstowner'));
    // A contract: no herotag is read for it, so nothing clears the old one.
    view.rerender(<AddressLine address={A_CONTRACT} short={false} />);
    await act(async () => undefined);
    expect(line(view.container)).toEqual({
      shows: A_CONTRACT,
      isFor: A_CONTRACT
    });
  });
});

describe('the banner of a safe that is not in its own hands', () => {
  const banner = () =>
    screen.getByText(/This safe is not in its own hands/)
      .parentElement as HTMLElement;

  const open = async (owner: string) => {
    (readContractInfo as jest.Mock).mockResolvedValue(ownedBy(owner));
    render(
      <MemoryRouter initialEntries={[`/safe/${SAFE}`]}>
        <Routes>
          <Route path='/safe/:address' element={<Safe />} />
        </Routes>
      </MemoryRouter>
    );
    await screen.findByText(/This safe is not in its own hands/);
  };

  test('control: it names the owner the page read', async () => {
    setLabel(FIRST_OWNER, 'Deployer');
    await open(FIRST_OWNER);
    expect(line(banner())).toEqual({ shows: 'Deployer', isFor: FIRST_OWNER });
  });

  test('when the owner changes, it does not go on naming the old one', async () => {
    setLabel(FIRST_OWNER, 'Deployer');
    await open(FIRST_OWNER);
    expect(line(banner())).toEqual({ shows: 'Deployer', isFor: FIRST_OWNER });

    // The owner hands the safe to another wallet; the page reads it again.
    (readContractInfo as jest.Mock).mockResolvedValue(ownedBy(NEXT_OWNER));
    fireEvent.click(screen.getByRole('button', { name: /Refresh|Loading/ }));
    await waitFor(() => expect(line(banner()).isFor).toBe(NEXT_OWNER));
    await act(async () => undefined);
    expect(line(banner())).toEqual({ shows: NEXT_OWNER, isFor: NEXT_OWNER });
  });
});
