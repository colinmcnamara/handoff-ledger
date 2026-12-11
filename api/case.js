// POST /api/case?action=create|add|status|milestone  -- all writes go through here with the service role.
// ponytail: no sign-in, anyone can edit an unlocked case. Add Supabase Auth (GitHub) + RLS per case member before real use.
const { check, save, parseRepo, gh } = require('./check.js');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = ['identified', 'notified', 'acknowledged', 'fixed'];
const MILESTONES = ['notify', 'customers', 'report', 'advisory', 'factual', 'remediation'];

async function db(path, method = 'GET', body, prefer = 'return=representation') {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const r = await fetch(`${url}/rest/v1/${path}`, {
    method, headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: prefer },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`db ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

const FIX = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|commit)\/([0-9a-f]{1,40})\b/i;
// open | closed | merged | released. "released" = the latest release tag contains the fix commit.
// ponytail: looks at the latest release only; walk all tags if a project ships fixes on older branches.
async function fixState(url) {
  const m = FIX.exec(url || '');
  if (!m) return null;
  const [, repo, kind, id] = m;
  let sha = id;
  if (kind === 'pull') {
    const pr = await gh(`/repos/${repo}/pulls/${id}`);
    if (!pr.body) return null;
    if (!pr.body.merged) return { state: pr.body.state === 'open' ? 'open' : 'closed', tag: null };
    sha = pr.body.merge_commit_sha;
  } else if (!(await gh(`/repos/${repo}/commits/${id}`)).body) return null;
  const rel = await gh(`/repos/${repo}/releases/latest`);
  let tag = rel.body && rel.body.tag_name;
  if (!tag) { const t = await gh(`/repos/${repo}/tags?per_page=1`); tag = t.body && t.body[0] && t.body[0].name; }
  if (tag) {
    const cmp = await gh(`/repos/${repo}/compare/${sha}...${encodeURIComponent(tag)}`);
    if (cmp.body && ['ahead', 'identical'].includes(cmp.body.status)) return { state: 'released', tag };
  }
  return { state: 'merged', tag: tag || null };
}
async function syncFix(caseId, repo, url) {
  const f = await fixState(url);
  if (!f) return false;
  await db(`case_parties?case_id=eq.${caseId}&repo=eq.${encodeURIComponent(repo)}`, 'PATCH',
    { fix_url: url, fix_state: f.state, fix_tag: f.tag, fix_checked_at: new Date().toISOString() });
  return true;
}

module.exports = async (req, res) => {
  const q = req.query;
  try {
    if (q.action === 'create') {
      const title = String(q.title || '').trim();
      if (title.length < 3 || title.length > 80) return bad(res, 'Title: 3 to 80 characters.');
      const [row] = await db('cases', 'POST', { title });
      return res.json(row);
    }
    if (!UUID.test(q.case || '')) return bad(res, 'Unknown case.');
    const [c] = await db(`cases?id=eq.${q.case}&select=*`);
    if (!c) return bad(res, 'Unknown case.', 404);
    if (q.action === 'refresh') { // re-reads public GitHub state only, so it is allowed on reference cases
      const rows = await db(`case_parties?case_id=eq.${c.id}&fix_url=not.is.null&select=repo,fix_url`);
      for (const r of rows.slice(0, 20)) await syncFix(c.id, r.repo, r.fix_url);
      return res.json({ ok: true, checked: rows.length });
    }
    if (c.locked) return bad(res, 'This is a reference case. Start your own to edit.', 403);
    if (q.action === 'fix') {
      const repo = parseRepo(q.repo);
      if (!repo || !FIX.test(q.url || '')) return bad(res, 'Paste a GitHub pull request or commit URL.');
      if (!(await syncFix(c.id, repo, FIX.exec(q.url)[0]))) return bad(res, 'Could not read that PR or commit.');
      return res.json({ ok: true });
    }

    if (q.action === 'add') {
      const repo = parseRepo(q.repo);
      if (!repo) return bad(res, 'Enter a repo as owner/name.');
      const result = await check(repo);
      if (result.error) return bad(res, result.error, result.status);
      await save(result);
      await db('case_parties', 'POST', { case_id: c.id, repo: result.repo }, 'resolution=ignore-duplicates');
      return res.json(result);
    }
    if (q.action === 'status') {
      const repo = parseRepo(q.repo);
      if (!repo || !STATUSES.includes(q.status)) return bad(res, 'Bad status.');
      await db(`case_parties?case_id=eq.${c.id}&repo=eq.${encodeURIComponent(repo)}`, 'PATCH',
        { status: q.status, updated_at: new Date().toISOString() });
      return res.json({ ok: true });
    }
    if (q.action === 'milestone') {
      if (!MILESTONES.includes(q.key)) return bad(res, 'Bad milestone.');
      const done = { ...c.done };
      if (q.undo) delete done[q.key]; else done[q.key] = new Date().toISOString();
      await db(`cases?id=eq.${c.id}`, 'PATCH', { done });
      return res.json({ ok: true });
    }
    if (q.action === 'value') {
      const usd = Number(q.usd);
      if (!['direct', 'bounty', 'broker', 'criminal'].includes(q.key) || !Number.isInteger(usd) || usd < 0 || usd > 1e9) return bad(res, 'Enter whole dollars.');
      await db(`cases?id=eq.${c.id}`, 'PATCH', { value: { ...c.value, [q.key]: usd } });
      return res.json({ ok: true });
    }
    if (q.action === 'seal') {
      if (!/^[0-9a-f]{64}$/.test(q.commitment || '')) return bad(res, 'Bad commitment.');
      // Write once: the filter makes a second seal a no-op.
      const rows = await db(`cases?id=eq.${c.id}&commitment=is.null`, 'PATCH', { commitment: q.commitment, sealed_at: new Date().toISOString() });
      if (!rows.length) return bad(res, 'This case is already sealed.', 409);
      return res.json({ ok: true });
    }
    return bad(res, 'Unknown action.');
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Something failed. Try again.' });
  }
};
