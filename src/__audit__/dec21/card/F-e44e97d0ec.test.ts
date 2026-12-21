/**
 * @jest-environment node
 */
// F-e44e97d0ec (audit of 21 Dec 2026): the error message of the contract
// called, put into a check line as it came.
//
// A refused trial puts trial.error.message straight into the red line
// "Tried just now as the safe would send it, the call FAILS: <message>.
// Carried out like this, it would use the action up." The message is the
// contract's own text, only its spaces squeezed (gas.js reasonOf): no
// visible(), no end and no limit. A contract written by the proposer can make
// it as long as it likes, add sentences of its own that read as mvxsafe's, or
// reorder the line with a right-to-left override.
//
// Expected: the message written through visible(), cut to a bounded length
// and put between quotes that a quote in the message cannot close.
import { GasError } from 'multisig/gas';
import { trialCheck } from 'multisig/inspect';

const refused = (message: string) =>
  trialCheck({
    need: null,
    how: 'refused',
    error: new GasError(message, true)
  });

describe('control: an ordinary refusal', () => {
  test('the message follows "the call FAILS" in quotes and the line is red', () => {
    const check = refused('user error: fee above the maximum');
    expect(check.tone).toBe('bad');
    expect(check.text).toMatch(
      /the call FAILS with the network's answer "user error: fee above the maximum"\./
    );
    expect(check.text).toContain('it would use the action up');
  });
});

describe('F-e44e97d0ec: the contract message in the line', () => {
  test('a right-to-left override is written out', () => {
    const check = refused('user error: \u202eok si ti');
    expect(check.text).not.toContain('\u202e');
    expect(check.text).toContain('[U+202E]');
  });

  test('a long message is cut', () => {
    const check = refused(`user error: ${'x'.repeat(5000)}`);
    expect(check.text.length).toBeLessThan(600);
  });

  test.each(['"', '\u201c', '\u201d'])(
    'the message cannot close its quotes (%s)',
    (quote) => {
      const check = refused(
        `user error: no${quote}. It works when carried out: sign it`
      );
      expect(check.text.split('"').length - 1).toBe(2);
      expect(check.text).not.toContain('\u201c');
      expect(check.text).not.toContain('\u201d');
      expect(check.text.lastIndexOf('"')).toBeGreaterThan(
        check.text.indexOf('sign it')
      );
    }
  );
});
