// node test.js
const assert = require('assert');
const { score, hasContact, parseRepo } = require('./api/check.js');

const lvl = (private_reporting, contact, advisories) => score({ private_reporting, contact, advisories, policy: contact }).level;
assert.strictEqual(lvl(false, false, 5), 0); // advisories without a way in is still unreachable
assert.strictEqual(lvl(true, false, 0), 1);
assert.strictEqual(lvl(false, true, 0), 1);
assert.strictEqual(lvl(true, true, 3), 2);
assert.strictEqual(score({ private_reporting: true, contact: true, advisories: 1 }).verdict, 'Responsive');

assert.ok(hasContact('mail security@example.org'));
assert.ok(hasContact('see https://example.org/security/report'));
assert.ok(!hasContact('We take security seriously.'));

assert.strictEqual(parseRepo('https://github.com/istio/istio/'), 'istio/istio');
assert.strictEqual(parseRepo(' vllm-project/semantic-router.git '), 'vllm-project/semantic-router');
assert.strictEqual(parseRepo('istio'), null);
assert.strictEqual(parseRepo('a/b?x=<script>'), 'a/b');
console.log('ok');
