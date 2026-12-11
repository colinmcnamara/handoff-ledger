// POST /api/case?action=create|add|status|milestone  -- all writes go through here with the service role.
// ponytail: no sign-in, anyone can edit an unlocked case. Add Supabase Auth (GitHub) + RLS per case member before real use.
const { check, save, parseRepo, gh, isPublic } = require('./check.js');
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

// Who is calling: the Supabase Auth user behind the bearer token, checked with Supabase itself. null if none.
async function uidOf(req) {
  const h = (req.headers && req.headers.authorization) || '';
  if (!h.startsWith('Bearer ')) return null;
  const r = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, { headers: { apikey: process.env.SUPABASE_ANON_KEY, Authorization: h } });
  return r.ok ? ((await r.json()).id || null) : null;
}

const FIX = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|commit)\/([0-9a-f]{1,40})\b/i;
// open | closed | merged | released. "released" = the latest release tag contains the fix commit.
// ponytail: looks at the latest release only; walk all tags if a project ships fixes on older branches.
async function fixState(url) {
  const m = FIX.exec(url || '');
  if (!m) return null;
  const [, repo, kind, id] = m;
  if (!(await isPublic(repo))) return null; // never read private repos with the server token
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
// Evidence for a milestone. Only GitHub is read, so this cannot be pointed at arbitrary hosts.
// advisory URL -> notify = advisory created_at, advisory = published_at.  release URL -> remediation = release published_at.
const ADVISORY = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/security\/advisories\/(GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})$/i;
const RELEASE = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases\/tag\/([\w.+-]{1,80})$/;
async function evidenceTime(key, url) {
  let m = ADVISORY.exec(url);
  if (m && !(await isPublic(m[1]))) return null;
  if (m && (key === 'notify' || key === 'advisory')) {
    const a = await gh(`/repos/${m[1]}/security-advisories/${m[2]}`);
    if (!a.body || a.body.state !== 'published') return null;
    return { at: key === 'notify' ? a.body.created_at : a.body.published_at, source: key === 'notify' ? 'GitHub advisory, created' : 'GitHub advisory, published' };
  }
  m = RELEASE.exec(url);
  if (m && key === 'remediation') {
    const r = await gh(`/repos/${m[1]}/releases/tags/${encodeURIComponent(m[2])}`);
    if (!r.body || r.body.draft) return null;
    return { at: r.body.published_at, source: 'GitHub release ' + m[2] };
  }
  return null;
}
async function verify(c, key, url) {
  const e = await evidenceTime(key, url);
  if (!e || !e.at) return false;
  await db(`cases?id=eq.${c.id}`, 'PATCH', { done: { ...c.done, [key]: e.at }, evidence: { ...c.evidence, [key]: { url, source: e.source, verified: true } } });
  return true;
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
      const [row] = await db('cases', 'POST', { title, owner: await uidOf(req) });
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
    if (c.owner && c.owner !== (await uidOf(req))) return bad(res, 'Only the person who opened this case can change it. Open your own to try.', 403);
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
      const evidence = { ...c.evidence }; delete evidence[q.key];
      if (q.undo) delete done[q.key]; else done[q.key] = new Date().toISOString();
      await db(`cases?id=eq.${c.id}`, 'PATCH', { done, evidence });
      return res.json({ ok: true });
    }
    if (q.action === 'value') {
      const usd = Number(q.usd);
      if (!['direct', 'bounty', 'broker', 'criminal'].includes(q.key) || !Number.isInteger(usd) || usd < 0 || usd > 1e9) return bad(res, 'Enter whole dollars.');
      await db(`cases?id=eq.${c.id}`, 'PATCH', { value: { ...c.value, [q.key]: usd } });
      return res.json({ ok: true });
    }
    if (q.action === 'evidence') {
      if (!MILESTONES.includes(q.key)) return bad(res, 'Bad milestone.');
      if (!(await verify(c, q.key, String(q.url || '').trim()))) return bad(res, 'Could not verify. Use a published GitHub advisory URL (notify, advisory) or a release tag URL (remediation).');
      return res.json({ ok: true });
    }
    if (q.action === 'event') {
      const repo = parseRepo(q.repo);
      const CH = ['private advisory', 'security contact', 'email', 'slack', 'public issue', 'pull request', 'in person', 'other'], OUT = ['sent', 'bounced', 'no reply yet', 'acknowledged', 'no private channel'];
      if (!repo || !CH.includes(q.channel) || !OUT.includes(q.outcome)) return bad(res, 'Pick a channel and an outcome.');
      const party = await db(`case_parties?case_id=eq.${c.id}&repo=eq.${encodeURIComponent(repo)}&select=repo`);
      if (!party.length) return bad(res, 'That project is not on this case.');
      await db('case_events', 'POST', { case_id: c.id, repo, channel: q.channel, outcome: q.outcome });
      return res.json({ ok: true });
    }
    if (q.action === 'link') { // repo waits on another party of the same case; on=none clears it
      const repo = parseRepo(q.repo), on = q.on === 'none' ? null : parseRepo(q.on);
      if (!repo || (q.on !== 'none' && !on) || repo === on) return bad(res, 'Pick two different projects on this case.');
      const rows = await db(`case_parties?case_id=eq.${c.id}&select=repo,waits_on`);
      if (!rows.some((r) => r.repo === repo) || (on && !rows.some((r) => r.repo === on))) return bad(res, 'Both projects must be on this case.');
      if (on && rows.some((r) => r.repo === on && r.waits_on === repo)) return bad(res, 'That would make a loop.');
      await db(`case_parties?case_id=eq.${c.id}&repo=eq.${encodeURIComponent(repo)}`, 'PATCH', { waits_on: on });
      return res.json({ ok: true });
    }
    if (q.action === 'file') { // record an encrypted upload. Only the case owner, only inside their own folder.
      const uid = await uidOf(req);
      if (!uid || c.owner !== uid) return bad(res, 'Only the person who opened this case can attach files.', 403);
      const size = Number(q.size);
      if (!new RegExp(`^${uid}/${c.id}/[0-9a-f-]{36}\\.bin$`).test(q.path || '') || !/^[A-Za-z0-9 ._-]{1,80}$/.test(q.name || '') || !/^[0-9a-f]{64}$/.test(q.sha256 || '') || !Number.isInteger(size) || size < 1 || size > 2200000) return bad(res, 'Bad file record.');
      await db('case_files', 'POST', { case_id: c.id, path: q.path, name: q.name, size, sha256: q.sha256 });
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

Object.assign(module.exports, { verify, db });
