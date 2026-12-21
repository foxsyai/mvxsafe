// Text that a checked site chose, made safe to print in a terminal: every C0 and C1 control character becomes
// '?'. An escape sequence starts with one, and a newline would start a line of the site's own, so the site
// cannot clear the screen, move the cursor, hide the FAIL line or forge an OK line (X-c81fb8293a, X-916bb74f81).
export const printable = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f]/g, '?');
