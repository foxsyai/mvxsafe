/**
 * @jest-environment node
 */
// A leading byte-order mark (U+FEFF) is kept wherever bytes from the chain are
// read as text (audit FIN-SGN-05, 5 Dec 2026). A plain TextDecoder drops it,
// so the name read was not the name the chain runs.
import { callData } from 'multisig/inspect';
import { textOf } from 'multisig/text';
import { wasmFunctionExports } from 'multisig/wasmExports';
import { wireCall } from 'multisig/wireCall';

const BOM = [0xef, 0xbb, 0xbf];
const withBom = (text: string) =>
  Uint8Array.from([...BOM, ...Buffer.from(text)]);
const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));

test('the text keeps it', () => {
  expect(textOf(withBom('ESDTTransfer'))).toBe('﻿ESDTTransfer');
  expect(textOf(undefined)).toBe('');
});

test('the call tried as the safe carries it, as the stored line does', () => {
  const line = callData(withBom('ESDTTransfer'), [Uint8Array.of(1)]);
  expect(Array.from(Buffer.from(line)).slice(0, 3)).toEqual(BOM);
  expect(line.slice(1)).toBe('ESDTTransfer@01');
});

test('before the digits of a hidden argument, it is not hex', () => {
  const endpoint = Uint8Array.from([
    ...Buffer.from('f@'),
    ...BOM,
    ...Buffer.from('64')
  ]);
  expect(wireCall(endpoint, []).unreadable).toBe(true);
});

test('an export named with it is not the upgrade function', () => {
  // init, then "﻿upgrade": ten bytes of name.
  const code = bytes(
    '0061736d01000000' +
      '0715' +
      '02' +
      '04696e69740000' +
      '0a' +
      'efbbbf' +
      '75706772616465' +
      '0001'
  );
  const names = wasmFunctionExports(code);
  expect(names).toEqual(['init', '﻿upgrade']);
  expect(names).not.toContain('upgrade');
});
