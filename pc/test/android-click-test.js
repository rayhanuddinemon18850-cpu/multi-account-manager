// Regression: Android account card tap must open the account browser.
// Guards against relying only on ListView.onItemClick (not delivered when
// row descendants consume touches) and against silent Gecko failures.
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname,
  '../../android/app/src/main/java/com/multiaccountmanager/app/MainActivity.kt'), 'utf8');
function assert(cond, msg) { if (!cond) { console.error('FAIL:', msg); process.exit(1); } }
assert(/isClickable = true[\s\S]{0,300}setOnClickListener \{ openAccount\(account\) \}/.test(src),
  'account row must have explicit click -> openAccount');
assert(src.includes('browserScreen.bringToFront()'),
  'openAccount must bring browser screen to front');
assert(src.includes('account.startUrl.ifBlank { presetById(account.service).url }'),
  'blank startUrl must fall back to preset URL');
assert(src.includes('Could not open ${account.name}'),
  'Gecko failure must be surfaced, not silent');
assert(!src.includes('LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))\n            LinearLayout.LayoutParams'),
  'stray duplicate LayoutParams line (syntax error) must not return');
console.log('android-click-test PASS');
