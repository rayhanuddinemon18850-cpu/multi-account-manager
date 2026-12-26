'use strict';

// Detect whether an account page (Claude/ChatGPT style) is currently
// generating a reply, from a small snapshot: visible button labels and
// the tail of the page text. Pure, no Electron, unit-testable.
// Returns { working: true|false, reason } — false also when a limit
// message is showing (generation has stopped, waiting for reset).

const STOP_BUTTON = /^(stop|stop generating|stop response|stop streaming|stop generating response|cancel generation)$/i;
const LIMIT_TEXT = /(limit (will )?reset|usage limit|reached your (usage )?limit|out of (free )?messages|try again (at|in))/i;
const THINKING_TEXT = /(claude is thinking|thinking\.\.\.|generating\.\.\.|generating response|working on it\.\.\.|streaming\.\.\.)/i;

function detectWorking(snapshot) {
  const buttons = (snapshot && snapshot.buttons) || [];
  const text = String((snapshot && snapshot.text) || '');
  for (const label of buttons) {
    if (STOP_BUTTON.test(String(label || '').trim())) {
      return { working: true, reason: 'stop-button' };
    }
  }
  if (LIMIT_TEXT.test(text)) return { working: false, reason: 'limit' };
  // Thinking/streaming wording only counts near the end of the page
  // (the live area), not in old chat history.
  if (THINKING_TEXT.test(text.slice(-2000))) {
    return { working: true, reason: 'thinking-text' };
  }
  return { working: false, reason: 'idle' };
}

module.exports = { detectWorking };
