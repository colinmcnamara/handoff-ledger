// GET /api/complete?case=<uuid> -- is this disclosure actually complete?
// The rule is one pure function. test.js checks its properties over EVERY state of a bounded model
// (all milestone states x all party states for up to two parties), so the claims below are checked
// exhaustively, not sampled. This is explicit-state model checking of the rule, not a proof about GitHub.
const MILESTONES = ['notify', 'customers', 'report', 'advisory', 'factual', 'remediation'];

function complete(c, parties) {
  const reasons = [];
  for (const key of MILESTONES) {
    const v = (c.done || {})[key];
    if (v === 'n/a') continue;
    if (!v) reasons.push(`clock "${key}" has not been met`);
    else if (!(c.evidence || {})[key]) reasons.push(`clock "${key}" is attested by a person, not verified by evidence`);
  }
  if (!parties.length) reasons.push('no project is listed');
  for (const p of parties) {
    if (p.status !== 'fixed') reasons.push(`${p.repo} is not marked fixed`);
    if (p.fix_state !== 'released') reasons.push(`${p.repo} has no fix confirmed in a release`);
    if (p.waits_on) {
      const up = parties.find((x) => x.repo === p.waits_on);
      if (!up || up.fix_state !== 'released') reasons.push(`${p.repo} waits on ${p.waits_on}, which has not shipped`);
    }
  }
  return { complete: reasons.length === 0, reasons };
}

module.exports = async (req, res) => {
  const id = String(req.query.case || '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: 'Unknown case.' });
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_ANON_KEY, h = { apikey: key, Authorization: `Bearer ${key}` };
  const [[c], parties] = await Promise.all([
    fetch(`${url}/rest/v1/cases?id=eq.${id}&select=done,evidence`, { headers: h }).then((r) => r.json()),
    fetch(`${url}/rest/v1/case_parties?case_id=eq.${id}&select=repo,status,fix_state,waits_on`, { headers: h }).then((r) => r.json()),
  ]);
  if (!c) return res.status(404).json({ error: 'Unknown case.' });
  res.json(complete(c, parties));
};
Object.assign(module.exports, { complete, MILESTONES });
