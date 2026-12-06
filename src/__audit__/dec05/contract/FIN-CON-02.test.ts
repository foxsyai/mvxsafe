/**
 * @jest-environment node
 *
 * FIN-CON-02: the safe list card is silent when a safe is not in its own
 * hands, so a safe a single wallet can replace the code of looks, at a glance,
 * exactly like one only its board can change.
 *
 * A multisig that is owned by an ordinary wallet (not by itself) can have its
 * code replaced, or its owner handed on, by that wallet alone -- no board, no
 * quorum (upgradeContract / ChangeOwnerAddress are owner-only on the VM). The
 * safe's OWN page already says this in red: Safe.tsx renders "This safe is not
 * in its own hands. Its owner can replace the contract's code alone, without
 * the board" whenever `contract.ownerAddress !== address`, and readContractInfo
 * reads `ownerAddress` for exactly that purpose.
 *
 * The list of safes does not. readCard calls readContractInfo (so the owner is
 * already fetched) but keeps only `identity: identityOf(info.codeHash)` and
 * drops `info.ownerAddress`; SafeCard has no owner field; Safes.tsx renders a
 * warning for identity 'other' / 'unverified' but nothing about ownership. So a
 * safe that runs the genuine multisig code (identity 'known') yet is owned by a
 * stranger's wallet is shown on the list as an ordinary "2 of 3" safe in good
 * standing -- the one place a signer scans before funding or trusting a safe
 * opened from a link.
 *
 * Correct behaviour, asserted here: readCard must carry the owner when it is
 * not the safe itself, so the list can warn as the page does. The control (a
 * safe that owns itself) must carry no such flag.
 *
 * This asserts the reader, not pixels: the list cannot warn about something the
 * card never carries. The suggested fix adds `ownerAddress` to SafeCard, set
 * from the `info.ownerAddress` readCard already reads, and a warning in
 * Safes.tsx mirroring the safe page.
 */
jest.mock(
  'multisig/network',
  () => require('../../../multisig/tests/contractsMock').contractsNetworkMock
);

import { readCard } from 'multisig/reads';
import { contract, mockAccounts } from '../../../multisig/tests/contractsMock';
import { ALICE, BOB, CAROL, SAFE, useChain } from '../../display/fixtures';

// Hex of the shipped MULTISIG_CODE_HASH; contract() base64-encodes it to the
// exact code hash the app ships, so identityOf returns 'known'.
const KNOWN_HASH_HEX =
  'f5658529c51ccc2985e8b2977374c909417ed07efb92b1deaf800137f5c25861';
// An ordinary wallet that is not the safe.
const WALLET = BOB;

/** The foreign owner the list would need in order to warn, or null if absent. */
const foreignOwner = (card: unknown): string | null => {
  const owner = (card as { ownerAddress?: string }).ownerAddress;
  return owner && owner !== SAFE ? owner : null;
};

beforeEach(() => {
  useChain({ quorum: 2, board: [ALICE, BOB, CAROL], pending: [] });
  delete mockAccounts[SAFE];
});

test('control: a safe that owns itself (known code) flags no foreign owner', async () => {
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: KNOWN_HASH_HEX });
  const card = await readCard(SAFE);
  expect(card.identity).toBe('known');
  expect(foreignOwner(card)).toBeNull();
});

test('a known-code safe owned by a wallet must carry that owner so the list can warn', async () => {
  // Genuine multisig code (identity 'known'), but a wallet, not the safe, owns
  // it: that wallet can replace the code or the owner with no board vote.
  mockAccounts[SAFE] = contract({ owner: WALLET, hash: KNOWN_HASH_HEX });
  const card = await readCard(SAFE);
  // The list shows it as an ordinary known safe today...
  expect(card.identity).toBe('known');
  // ...and must carry the foreign owner so it can say "not in its own hands".
  expect(foreignOwner(card)).toBe(WALLET);
});
