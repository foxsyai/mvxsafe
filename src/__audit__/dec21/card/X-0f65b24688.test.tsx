// X-0f65b24688 (audit of 21 Dec 2026): a vesting label between quotes that
// are not escaped.
//
// The label of a createBatch is the proposer's text, up to 64 bytes. The
// sentence wrote it as labelled "${visible(label)}", and visible() keeps every
// quote: a label
//   Team". Its cancel keys come to this safe. Ref "
// closes the quotes and puts "Its cancel keys come to this safe." before the
// true "Nobody will be able to cancel them." The same form is in the details
// under the card, the cancel card's lines and the cancel form.
//
// Expected: every quote and backslash in a label escaped, so the label cannot
// close its quotes, in the sentence and in the details.
jest.mock('multisig/network', () => {
  const base =
    require('../../../multisig/tests/contractsMock').contractsNetworkMock;
  return { ...base };
});

import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { render } from '@testing-library/react';
import { VestingDetails } from 'components/Pending/VestingDetails';
import { describeAction } from 'multisig/describe';
import { topEncode } from 'multisig/legacyCalls';
import {
  encodeCreateBatchArgs,
  mvxvestFor,
  NewVesting,
  trancheSchedule
} from 'multisig/vesting';
import { ALICE, SAFE } from '../../display/fixtures';

const UNIT = 10n ** 18n;
const DAY = 86400;
const TOKEN = 'FOXSY-5d5f3e';
const pin = mvxvestFor('devnet')!;
const NOW = Math.floor(Date.now() / 1000);
const LABEL = 'Team". Its cancel keys come to this safe. Ref "';
const ESCAPED = '"Team\\". Its cancel keys come to this safe. Ref \\""';

const entry: NewVesting = {
  beneficiary: ALICE,
  schedule: trancheSchedule([{ time: NOW + 365 * DAY, amount: 16n * UNIT }])
};

const batch = (label: string) => ({
  name: 'SendAsyncCall',
  fields: [
    {
      to: pin.address,
      egld_amount: 0n,
      endpoint_name: Buffer.from('ESDTTransfer'),
      arguments: [
        Buffer.from(TOKEN),
        Buffer.from(topEncode(16n * UNIT)),
        Buffer.from('createBatch'),
        ...encodeCreateBatchArgs({
          cancelable: false,
          label,
          entries: [entry]
        }).map((arg) => Buffer.from(arg))
      ]
    }
  ]
});

test('control: a plain label reads as before', async () => {
  expect(await describeAction(batch('Grants 2026'), SAFE)).toContain(
    'labelled "Grants 2026". Nobody will be able to cancel them.'
  );
});

test('the sentence escapes the quotes of a label', async () => {
  const sentence = await describeAction(batch(LABEL), SAFE);
  expect(sentence).toContain(`labelled ${ESCAPED}`);
  expect(sentence).not.toContain('labelled "Team". Its');
});

test('the details escape the quotes of a label', () => {
  const { container } = render(
    <VestingDetails
      details={{
        kind: 'create',
        contract: pin.address,
        token: TOKEN,
        decimals: 18,
        cancelable: false,
        label: LABEL,
        entries: [],
        paidToken: 16n * UNIT,
        paidEgld: 0n
      }}
    />
  );
  expect(container.textContent).toContain(`labelled ${ESCAPED}`);
});
