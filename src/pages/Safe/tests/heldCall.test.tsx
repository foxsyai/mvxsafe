// A card whose checks found what no board should sign, such as a function
// name that hides arguments after "@" (audit FIN-CAL-01, 5 Dec 2026): Sign is
// held for as long as the answer stands, unlike a failed check there is
// nothing to run again, and Discard stays to clear it.
jest.mock(
  'multisig/network',
  () => require('../../../__audit__/nov01/redteam/RED-03.mock').networkMock
);
jest.mock('lib', () => require('../../../__audit__/display/mocks').libMock);
jest.mock(
  'multisig/actions',
  () => require('../../../__audit__/display/mocks').actionsMock
);
jest.mock('multisig/reads', () => {
  const actual = jest.requireActual('multisig/reads');
  return { ...actual, readCardChecks: jest.fn(actual.readCardChecks) };
});

import '../../../__audit__/display/restoreSetImmediate';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { MULTISIG_CODE_HASH } from 'multisig/legacyCalls';
import { readCardChecks } from 'multisig/reads';
import { Safe } from 'pages/Safe/Safe';
import { connectAs } from '../../../__audit__/display/mocks';
import {
  BOB,
  configure,
  networkMock,
  SAFE
} from '../../../__audit__/nov01/redteam/RED-03.mock';

jest.setTimeout(60000);

const realChecks = jest.requireActual('multisig/reads').readCardChecks;
const baseApi = networkMock.api;
const HIDDEN =
  'Its function name hides 2 arguments after "@". Sign and Carry it out are held.';

const button = (name: string) =>
  screen.getAllByRole('button', { name })[0] as HTMLButtonElement;

beforeEach(() => {
  connectAs(BOB);
  window.localStorage.clear();
  window.sessionStorage.clear();
  (readCardChecks as jest.Mock).mockReset().mockImplementation(realChecks);
  (networkMock as any).api = (path: string) =>
    path === `/accounts/${SAFE}`
      ? Promise.resolve({
          balance: '0',
          ownerAddress: SAFE,
          codeHash: MULTISIG_CODE_HASH
        })
      : baseApi(path);
});

afterEach(() => {
  (networkMock as any).api = baseApi;
});

test('a held card keeps Sign off, offers no check to run again, and can be discarded', async () => {
  configure({ count: 1, bulkFails: false });
  (readCardChecks as jest.Mock).mockImplementation(async () => ({
    checks: [{ tone: 'bad', text: HIDDEN }],
    perform: { simulate: true },
    hold: true
  }));
  render(
    <MemoryRouter initialEntries={[`/safe/${SAFE}`]}>
      <Routes>
        <Route path='/safe/:address' element={<Safe />} />
      </Routes>
    </MemoryRouter>
  );
  await screen.findByText(HIDDEN, {}, { timeout: 20000 });
  await screen.findByRole('button', { name: 'Sign' }, { timeout: 20000 });
  await waitFor(() => expect(button('Discard').disabled).toBe(false), {
    timeout: 20000
  });
  expect(button('Sign').disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
});

test('the same card without the hold can be signed', async () => {
  configure({ count: 1, bulkFails: false });
  (readCardChecks as jest.Mock).mockImplementation(async () => ({
    checks: [{ tone: 'ok', text: 'The safe owns the contract it calls.' }],
    perform: { simulate: true }
  }));
  render(
    <MemoryRouter initialEntries={[`/safe/${SAFE}`]}>
      <Routes>
        <Route path='/safe/:address' element={<Safe />} />
      </Routes>
    </MemoryRouter>
  );
  await screen.findByText(
    'The safe owns the contract it calls.',
    {},
    { timeout: 20000 }
  );
  await waitFor(() => expect(button('Sign').disabled).toBe(false), {
    timeout: 20000
  });
});
