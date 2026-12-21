import { textOf } from './text';
import { u64Of } from './u64';

/**
 * The call the network really runs for a call action of the safe.
 *
 * The safe sends a call as one line: its function name as it is stored, then
 * each argument in hex, all joined by "@". The receiving node splits that line
 * on "@" again, takes the first part as the function and reads every later
 * part as a hex argument. So a stored name with "@" in it carries arguments of
 * its own: "ESDTTransfer@<token>@<amount>" with no arguments runs the
 * ESDTTransfer built-in and sends the safe's tokens (audit FIN-CAL-01,
 * 5 Dec 2026). mvxsafe's own form never proposes such a name.
 */
export interface WireCall {
  /** The function the node runs. */
  endpoint: Uint8Array;
  /** The arguments it runs it with: the ones hidden in the name come first. */
  args: Uint8Array[];
  /** How many arguments the stored name carries after its "@". */
  carried: number;
  /** No node can read the name: it names no function, or a part after "@" is not hex. */
  unreadable: boolean;
}

const AT = 0x40;
const HEX_PAIRS = /^(?:[0-9a-fA-F]{2})*$/;

const hexBytes = (text: string) => {
  const bytes = new Uint8Array(text.length / 2);
  for (let at = 0; at < bytes.length; at++) {
    bytes[at] = parseInt(text.slice(at * 2, at * 2 + 2), 16);
  }
  return bytes;
};

export const wireCall = (
  endpoint: Uint8Array,
  args: Uint8Array[]
): WireCall => {
  if (!endpoint.includes(AT)) {
    return { endpoint, args, carried: 0, unreadable: false };
  }
  const parts: Uint8Array[] = [];
  let start = 0;
  for (let at = 0; at <= endpoint.length; at++) {
    if (at === endpoint.length || endpoint[at] === AT) {
      parts.push(endpoint.slice(start, at));
      start = at + 1;
    }
  }
  const [name, ...hidden] = parts;
  const texts = hidden.map(textOf);
  const unreadable =
    name.length === 0 || texts.some((text) => !HEX_PAIRS.test(text));
  return {
    endpoint: name,
    args: unreadable ? args : [...texts.map(hexBytes), ...args],
    carried: hidden.length,
    unreadable
  };
};

/**
 * The call a token transfer makes after it, if any, as it is stored: the
 * function ESDTTransfer names in its third argument, ESDTNFTTransfer in its
 * fifth, MultiESDTNFTTransfer after its tokens, and the arguments that follow.
 *
 * The node builds that call as the raw name, "@" and each argument in hex, and
 * on the same-shard path splits it at "@" again (mx-chain-vm-go,
 * isSCExecutionAfterBuiltInFunc), so it goes through wireCall like the
 * action's own name (audit of 21 Dec 2026, F-9d54bfbae7 and X-0cb9bb7a81).
 */
export const callAfterTransfer = (
  name: string,
  args: Uint8Array[]
): { endpoint: Uint8Array; args: Uint8Array[] } | null => {
  let at = -1;
  if (name === 'ESDTTransfer') at = 2;
  if (name === 'ESDTNFTTransfer') at = 4;
  if (name === 'MultiESDTNFTTransfer' && args.length >= 2) {
    at = 2 + Number(u64Of(args[1])) * 3;
  }
  if (at < 0 || at >= args.length) return null;
  return { endpoint: args[at], args: args.slice(at + 1) };
};
