// Types for shownReason.js, which stays JavaScript so gas.js can import it in
// the devnet rehearsal.

/** The most of a contract's words a toast's title or a refusal repeats. */
export declare const REASON_MAX: number;

/**
 * The words with no control or format character, spaces collapsed, at most
 * REASON_MAX characters; undefined when nothing is left.
 */
export declare const shownReason: (said?: string) => string | undefined;
