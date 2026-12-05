/**
 * Bytes from the chain as text, every character kept. A plain TextDecoder
 * drops a leading byte-order mark (U+FEFF), so "﻿ESDTTransfer" read as
 * "ESDTTransfer" and the card said a token transfer the chain never runs; kept,
 * visible() shows it as [U+FEFF] (audit FIN-SGN-05, 5 Dec 2026).
 */
const UTF8 = new TextDecoder('utf-8', { ignoreBOM: true });

export const textOf = (bytes?: Uint8Array | null): string =>
  UTF8.decode(bytes ?? new Uint8Array(0));
