// A name is the one thing in this app a person authors, and it travels in the
// export file: whoever imports a file gets its names as they are. A name can
// hide characters that reverse the text or take no space, pass itself off as
// an address, or mix lookalike letters from two alphabets. The sentence a
// signer approves was already protected (DISP-10); names, shown on the board,
// in the history and in the header, were not (open since 7 Oct, fixed 11 Oct).
import { Address } from '@multiversx/sdk-core';
import { getLabel, mergeLabels, setLabel } from 'multisig/addressBook';

const address = (n: number) => {
  const bytes = Buffer.alloc(32, 7);
  bytes[31] = n;
  return new Address(bytes).toBech32();
};

beforeEach(() => window.localStorage.clear());

test('control: ordinary names pass unchanged, in any one alphabet', () => {
  mergeLabels({
    [address(1)]: 'Finance Lead',
    [address(2)]: 'Ops & Treasury',
    [address(3)]: 'Ana-Maria',
    [address(4)]: 'Лора Чолакова'
  });
  expect(getLabel(address(1))).toBe('Finance Lead');
  expect(getLabel(address(2))).toBe('Ops & Treasury');
  expect(getLabel(address(3))).toBe('Ana-Maria');
  expect(getLabel(address(4))).toBe('Лора Чолакова');
});

test('an imported name loses its invisible and direction-changing characters', () => {
  mergeLabels({
    [address(1)]: 'Trea‮sury',
    [address(2)]: 'Oper​ations',
    [address(3)]: '⁦Bob⁩',
    [address(4)]: 'Carolㅤ'
  });
  expect(getLabel(address(1))).toBe('Treasury');
  expect(getLabel(address(2))).toBe('Operations');
  expect(getLabel(address(3))).toBe('Bob');
  expect(getLabel(address(4))).toBe('Carol');
});

test('wide lookalike letters are folded into ordinary ones', () => {
  mergeLabels({ [address(1)]: 'Ｏｐｅｒａｔｉｏｎｓ' });
  expect(getLabel(address(1))).toBe('Operations');
});

test('a name that passes itself off as an address is refused', () => {
  mergeLabels({
    [address(1)]: 'erd1qqqqqqqq...lfe98p',
    [address(2)]: 'ｅｒｄ１ｑｑｑ'
  });
  expect(getLabel(address(1))).toBe('');
  expect(getLabel(address(2))).toBe('');
});

test('a word that mixes lookalike letters from two alphabets is refused', () => {
  // The second letter is a Cyrillic "а".
  mergeLabels({ [address(1)]: 'Pаypal' });
  expect(getLabel(address(1))).toBe('');
});

test('the same rules apply to a typed name and to one already stored', () => {
  setLabel(address(1), 'Dave‮');
  expect(getLabel(address(1))).toBe('Dave');
  window.localStorage.setItem(
    'mvxsafe.labels',
    JSON.stringify({ [address(2)]: 'Er‍in' })
  );
  expect(getLabel(address(2))).toBe('Erin');
});

// A name is shown in place of its address: an imported one already in use for
// another address is marked, as a safe's is (FIN-WEB-03, 5 Dec 2026).
test('an imported name already in use is marked "(imported)", even at full length', () => {
  setLabel(address(1), 'Finance lead');
  const long = 'A'.repeat(40);
  setLabel(address(2), long);
  expect(
    mergeLabels({
      [address(3)]: 'finance  LEAD',
      [address(4)]: 'Finance lead',
      [address(5)]: long
    })
  ).toEqual({ added: 3, marked: 3 });
  expect(getLabel(address(3))).toBe('finance LEAD (imported)');
  expect(getLabel(address(4))).toBe('Finance lead (imported 2)');
  expect(getLabel(address(5))).toBe(`${'A'.repeat(29)} (imported)`);
});
