/**
 * How many sends this tab has made. Each send's signals carry its number, so a
 * page waiting for one send is not let go by the signals of an earlier one
 * (FIN-WEB-08, 5 Dec 2026). A module of its own: the safe page reads it
 * without loading what signs and sends.
 */
let sends = 0;

/** Counts a send and returns its number. */
export const nextSend = () => ++sends;

/** The number of the newest send of this tab. */
export const latestSend = () => sends;
