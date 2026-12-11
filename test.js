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

// Exhaustive check of the completion rule over a bounded model: every combination of
// milestone states (missing, n/a, attested, verified) and party states for one or two parties.
{
  const { complete, MILESTONES } = require('./api/complete.js');
  const MS = [undefined, 'n/a', 'attested', 'verified'], ST = ['identified', 'notified', 'acknowledged', 'fixed'], FX = [null, 'open', 'closed', 'merged', 'released'];
  const partyStates = []; for (const status of ST) for (const fix_state of FX) for (const waits of [false, true]) partyStates.push({ status, fix_state, waits });
  let states = 0;
  const milestoneCombos = 4 ** MILESTONES.length;
  for (let m = 0; m < milestoneCombos; m++) {
    const done = {}, evidence = {}; let x = m, allMs = true;
    for (const key of MILESTONES) { const v = MS[x % 4]; x = Math.floor(x / 4); if (v === 'n/a') done[key] = 'n/a'; else if (v) { done[key] = '2026-01-01T00:00:00Z'; if (v === 'verified') evidence[key] = { verified: true }; } if (!(v === 'n/a' || v === 'verified')) allMs = false; }
    const c = { done, evidence };
    const check = (parties) => {
      states++;
      const r = complete(c, parties);
      const allShipped = parties.length > 0 && parties.every((p) => p.status === 'fixed' && p.fix_state === 'released');
      const waitsOk = parties.every((p) => !p.waits_on || (parties.find((q) => q.repo === p.waits_on) || {}).fix_state === 'released');
      // Soundness: "complete" is never reported while anything is unmet.
      if (r.complete) assert.ok(allMs && allShipped && waitsOk, 'complete reported with something unmet');
      // Completeness: when everything is met, it is reported complete (no false negatives).
      if (allMs && allShipped && waitsOk) assert.ok(r.complete, 'everything met but not reported complete');
      // Every refusal comes with a reason.
      assert.strictEqual(r.complete, r.reasons.length === 0);
    };
    check([]); // empty case
    for (const a of partyStates) {
      if (!a.waits) check([{ repo: 'a/a', status: a.status, fix_state: a.fix_state, waits_on: null }]);
      for (const b of partyStates) if (!b.waits) check([
        { repo: 'a/a', status: a.status, fix_state: a.fix_state, waits_on: a.waits ? 'b/b' : null },
        { repo: 'b/b', status: b.status, fix_state: b.fix_state, waits_on: null },
      ]);
    }
  }
  console.log(`completion rule: soundness and completeness hold in all ${states.toLocaleString()} states checked`);
}
