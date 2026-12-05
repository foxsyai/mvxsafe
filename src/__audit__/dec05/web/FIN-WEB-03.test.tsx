/**
 * FIN-WEB-03: an import file can give a second address a name already in use.
 *
 * RED-05 (1 Nov 2026): an import could put a stranger's safe under a name the
 * list already used; since then such a safe is marked "(imported)". The same
 * file carries a second set of names, `labels`, for any address at all: board
 * members, proposers, a safe's outside owner. importSafes hands them to
 * mergeLabels (src/multisig/addressBook.ts), which only refuses to replace the
 * name of an address that has one. A name the visitor already uses for another
 * address, or the same name for two addresses of the file, goes in unmarked,
 * and the page's notice speaks of safes only ("That file held nothing to add."
 * for a file that named a hundred addresses).
 *
 * A name is shown IN PLACE of the address (AddressLine: the name, else the
 * herotag, else the address): in "signed by" on every pending card, in the
 * board and proposer lists, in the history, on the red banner that names an
 * outside owner. So after such an import two different addresses read the
 * same on the page, with nothing to tell the visitor that one of the names
 * came from a file.
 *
 * Run, from the app folder: npx jest src/__audit__/dec05/web/FIN-WEB-03.test.tsx
 */
import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, render, screen } from '@testing-library/react';
import { AddressLine } from 'components/Address';
import { getLabel, setLabel } from 'multisig/addressBook';
import { importSafes } from 'multisig/savedSafes';

// No herotag is read here: every request is refused.
jest.mock('multisig/network', () => ({
  ...jest.requireActual('multisig/network'),
  api: jest.fn(async () => {
    throw new Error('offline');
  })
}));

const MEMBER = 'erd1v6zzkkmhhq9vrtyedy0xwmzdnme8tzj5pvcvlnrys87zmkunxezsvh4kq3';
const STRANGER =
  'erd1cus9zpgyg8ztpvr48j8w8lqack3u7gtlnxlum22cdl0k0vfwm3eq54npug';
const THIRD = 'erd1ydw9sph9z0cxggqtvwr59y27g5uw7atvdg03pec3tyyj9uafaujqsx035a';

/** A file as Export writes it, with these names in it. */
const fileWith = (labels: Record<string, string>) =>
  JSON.stringify({ app: 'mvxsafe', safes: [], labels });

/** What the page prints for each address, as a signer reads it. */
const shownFor = async (...addresses: string[]) => {
  await act(async () => {
    render(
      <>
        {addresses.map((address) => (
          <AddressLine key={address} address={address} />
        ))}
      </>
    );
  });
  return screen.getAllByRole('link').map((link) => link.textContent ?? '');
};

/** The same name, as the list compares the names of safes (RED-05). */
const sameName = (one: string, other: string) =>
  one.toLowerCase().replace(/\s+/g, ' ') ===
  other.toLowerCase().replace(/\s+/g, ' ');

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

test('control: an import names an address that has no name, and never renames one the visitor named', async () => {
  setLabel(MEMBER, 'Finance lead');
  importSafes(
    fileWith({ [MEMBER]: 'Somebody else', [STRANGER]: 'Operations' })
  );
  expect(getLabel(MEMBER)).toBe('Finance lead');
  expect(getLabel(STRANGER)).toBe('Operations');
  expect(await shownFor(MEMBER, STRANGER)).toEqual([
    'Finance lead',
    'Operations'
  ]);
});

test('an import cannot show a second address under a name the visitor uses for another', async () => {
  setLabel(MEMBER, 'Finance lead');
  importSafes(fileWith({ [STRANGER]: 'Finance lead' }));
  const [member, stranger] = await shownFor(MEMBER, STRANGER);
  expect(member).toBe('Finance lead');
  // Left out, or marked the way a safe's name is: never the very same name.
  expect(stranger).not.toBe('Finance lead');
});

test('nor in other capitals and spacing, which the list treats as the same name for a safe', async () => {
  setLabel(MEMBER, 'Finance lead');
  importSafes(fileWith({ [STRANGER]: 'finance  LEAD' }));
  const [member, stranger] = await shownFor(MEMBER, STRANGER);
  expect(sameName(member, stranger)).toBe(false);
});

test('nor two addresses of the file under one name', async () => {
  importSafes(
    fileWith({ [STRANGER]: 'Finance lead', [THIRD]: 'Finance lead' })
  );
  const [stranger, third] = await shownFor(STRANGER, THIRD);
  expect(sameName(stranger, third)).toBe(false);
});
