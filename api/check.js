// POST /api/check?repo=owner/name -> checks how reachable a repo is for a private security report,
// stores the result in Supabase, returns it.
const GH = 'https://api.github.com';

// Pure scoring, so test.js can check it without the network.
function score(s) {
  // The ladder from the Black October post. Level 3 (automated intake) cannot be seen from outside.
  const reachable = s.private_reporting || s.contact;
  const level = !reachable ? 0 : s.advisories > 0 ? 2 : 1;
  const verdict = ['Unreachable', 'Reachable', 'Responsive'][level];
  return { level, verdict };
}

// A policy "has a contact" if it gives an email, or a link to a reporting form.
function hasContact(text) {
  return /[\w.+-]+@[\w-]+\.[\w.-]+/.test(text) ||
    /https?:\/\/\S*(security|advisor|hackerone|bugcrowd|report)/i.test(text);
}

function parseRepo(input) {
  const m = String(input || '').trim()
    .replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/, '').replace(/\/+$/, '')
    .match(/^([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})/);
  return m ? `${m[1]}/${m[2]}` : null;
}

async function gh(path) {
  const headers = { 'User-Agent': 'reachable', Accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const r = await fetch(GH + path, { headers });
  return { status: r.status, body: r.ok ? await r.json() : null };
}

async function policyText(owner, name) {
  // Repo-level first, then the org-wide default in owner/.github.
  const places = [
    [`${owner}/${name}`, 'SECURITY.md'], [`${owner}/${name}`, '.github/SECURITY.md'],
    [`${owner}/${name}`, 'docs/SECURITY.md'], [`${owner}/.github`, 'SECURITY.md'],
  ];
  for (const [repo, path] of places) {
    const r = await gh(`/repos/${repo}/contents/${path}`);
    if (r.body && r.body.content) return Buffer.from(r.body.content, 'base64').toString('utf8');
  }
  return null;
}

async function check(repo) {
  const meta = await gh(`/repos/${repo}`);
  if (meta.status === 404 || (meta.body && meta.body.private)) return { error: 'Repo not found (or private).', status: 404 }; // the server token must never reveal private repos
  if (!meta.body) return { error: 'GitHub is rate limiting us. Try again in a minute.', status: 503 };
  const full = meta.body.full_name;
  const [owner, name] = full.split('/');
  const [pvr, adv, text] = await Promise.all([
    gh(`/repos/${full}/private-vulnerability-reporting`),
    gh(`/repos/${full}/security-advisories?per_page=100`),
    policyText(owner, name),
  ]);
  const signals = {
    private_reporting: !!(pvr.body && pvr.body.enabled),
    policy: !!text,
    contact: !!text && hasContact(text),
    advisories: Array.isArray(adv.body) ? adv.body.length : 0,
  };
  const { level, verdict } = score(signals);
  return { repo: full, score: level, verdict, signals, stars: meta.body.stargazers_count };
}

async function save(row) {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return;
  const r = await fetch(`${url}/rest/v1/checks?on_conflict=repo`, {
    method: 'POST',
    headers: {
      apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates',
    },
    body: JSON.stringify({ ...row, checked_at: new Date().toISOString() }),
  });
  if (!r.ok) console.error('supabase save failed', r.status, await r.text());
}

module.exports = async (req, res) => {
  const repo = parseRepo(req.query.repo);
  if (!repo) return res.status(400).json({ error: 'Enter a repo as owner/name.' });
  try {
    const result = await check(repo);
    if (result.error) return res.status(result.status).json({ error: result.error });
    await save(result);
    res.json(result);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Check failed. Try again.' });
  }
};
const isPublic = async (repo) => { const m = await gh(`/repos/${repo}`); return !!(m.body && m.body.private === false); };
Object.assign(module.exports, { score, hasContact, parseRepo, check, save, gh, isPublic });
