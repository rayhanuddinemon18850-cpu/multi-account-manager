'use strict';

// Detect a usage-limit reset time in account-page text (e.g. Claude's
// "Your limit will reset at 11:30 PM" / "resets in 2 hours 15 minutes").
// Pure text parsing, no Electron, so it is unit-testable in plain Node.
// Returns an ISO string, or '' when nothing confident is found.
// Only text near limit/reset wording is considered, so random clock
// times elsewhere on the page do not set a bogus reset.

const LIMIT_WORDS = /(limit|reset|usage|quota|try again|available|come back|out of (?:free )?messages?|message cap|free messages?)/i;

function atClockTime(now, hour, minute, ampm) {
  let h = hour;
  if (ampm) {
    const pm = /^p/i.test(ampm);
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
  }
  if (h > 23 || minute > 59) return '';
  const d = new Date(now.getTime());
  d.setHours(h, minute, 0, 0);
  // A reset message always points at the future: a clock time that has
  // already passed today means tomorrow (e.g. seen at 11 PM, reset 1 AM).
  if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
  return d.toISOString();
}

function parseResetFromText(text, nowInput) {
  const now = nowInput ? new Date(nowInput) : new Date();
  if (Number.isNaN(now.getTime())) return '';
  const body = String(text || '').replace(/\s+/g, ' ');
  if (!body || !LIMIT_WORDS.test(body)) return '';

  // Duration form: "resets in 2 hours 15 minutes", "try again in 45 minutes",
  // "limit resets in 5 hours", "available again in 1 hour".
  const dur = body.match(
    /(?:reset|try again|available(?: again)?|come back|limit|quota)[^.!?]{0,60}?\b(?:in|after)\s+(?:about\s+|around\s+|approx\.?\s*)?(?:(\d+)\s*(?:hours?|hrs?|h)\b)?\s*(?:(\d+)\s*(?:minutes?|mins?|m)\b)?/i);
  if (dur && (dur[1] || dur[2])) {
    const ms = (Number(dur[1] || 0) * 60 + Number(dur[2] || 0)) * 60000;
    if (ms > 0 && ms <= 8 * 24 * 3600000) return new Date(now.getTime() + ms).toISOString();
  }

  // Clock form near limit wording: "Your limit will reset at 11:30 PM",
  // "resets at 8:00 PM", "try again at 1:15 AM", "available again at 23:30".
  const clock = body.match(
    /(?:reset|try again|available(?: again)?|come back|limit|quota|out of (?:free )?messages?)[^.!?]{0,80}?\b(tomorrow\s+)?at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  if (clock && (clock[3] || clock[4])) {
    const iso = atClockTime(now, Number(clock[2]), Number(clock[3] || 0), clock[4]);
    if (iso && clock[1] && new Date(iso).getDate() === now.getDate()) return new Date(Date.parse(iso) + 86400000).toISOString();
    return iso;
  }

  // "reset time: 11:30 PM" / "resets 11:30 PM"
  const bare = body.match(
    /(?:reset(?:s|ting)?(?:\s+time)?)\s*(?:is\s*)?:?\s*(\d{1,2}):(\d{2})\s*(am|pm)\b/i);
  if (bare) return atClockTime(now, Number(bare[1]), Number(bare[2]), bare[3]);

  // No clock time, just "until tomorrow": Claude's "You're out of free
  // messages until tomorrow." (also singular "message", "no free messages
  // left until tomorrow", "try again tomorrow", "resets tomorrow").
  // Explicit times above win; here the literal reading is the start of
  // tomorrow (next local midnight) rather than an invented 9 AM, so the
  // account is not kept marked limited after it may already have reset.
  // "tomorrow morning" is the one vague form mapped to 9 AM tomorrow.
  const tom = body.match(
    /(?:out of (?:free )?messages?|no (?:free )?messages? (?:left|remaining)|free messages? (?:exhausted|used up)|message cap|limit|quota|reset(?:s|ting)?|try again|come back|available(?: again)?)[^.!?]{0,60}?\b(?:until|till|before)?\s*tomorrow(\s+morning)?\b/i);
  if (tom) {
    const d = new Date(now.getTime());
    d.setDate(d.getDate() + 1);
    d.setHours(tom[1] ? 9 : 0, 0, 0, 0);
    return d.toISOString();
  }

  return '';
}

module.exports = { parseResetFromText };
