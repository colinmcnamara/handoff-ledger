// node worker.js  -- runs on your own machine, next to the model. Pulls jobs; nothing calls in.
// env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, MODEL_URL (default http://127.0.0.1:8000/v1), MODEL (default qwen4-UNCENSORED)
const URL_ = process.env.SUPABASE_URL, KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const MODEL_URL = process.env.MODEL_URL || 'http://127.0.0.1:8000/v1';
const MODEL = process.env.MODEL || 'qwen4-UNCENSORED';
if (!URL_ || !KEY) { console.error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY'); process.exit(1); }

async function rpc(fn, args = {}) {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, {
    method: 'POST', headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error(`${fn} ${r.status} ${await r.text()}`);
  const t = await r.text(); return t ? JSON.parse(t) : null;
}

// The model only ever sees the repo name and four facts about it. No user text.
function prompt(job) {
  const s = job.signals;
  const route = s.private_reporting ? `Use GitHub private vulnerability reporting: https://github.com/${job.repo}/security/advisories/new`
    : s.contact ? 'The security policy names a contact. Use that contact.'
    : 'There is no private channel. The first message must be public and must only ask for a private contact.';
  return `Write a short first-contact note from a security researcher to the maintainers of ${job.repo}.
Facts: private vulnerability reporting ${s.private_reporting ? 'on' : 'off'}; security policy ${s.policy ? 'present' : 'missing'}; contact in policy ${s.contact ? 'yes' : 'no'}; published advisories ${s.advisories}.
Route: ${route}
Rules: under 120 words. Kind and plain. Maintainers are busy volunteers. Include NO vulnerability details, only that a finding and a proposed fix exist and will be shared privately. Offer the fix. No subject line, no placeholders except [name]. Plain text only: no markdown, no em dashes. Start with one line naming the route, then the note.`;
}

async function draft(job) {
  const r = await fetch(`${MODEL_URL}/chat/completions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, max_tokens: 400, temperature: 0.4,
      messages: [{ role: 'user', content: prompt(job) }],
      chat_template_kwargs: { enable_thinking: false } }),
  });
  if (!r.ok) throw new Error(`model ${r.status} ${await r.text()}`);
  return (await r.json()).choices[0].message.content.trim();
}

(async () => {
  console.log(`worker up. model ${MODEL} at ${MODEL_URL}. pulling from queue "handoffs"`);
  for (;;) {
    try {
      const job = await rpc('next_handoff');
      if (!job) { await new Promise((r) => setTimeout(r, 1500)); continue; }
      const t = Date.now();
      const text = await draft(job);
      await rpc('finish_handoff', { p_msg_id: job.msg_id, p_repo: job.repo, p_draft: text });
      console.log(`drafted ${job.repo} (level ${job.level}) in ${((Date.now() - t) / 1000).toFixed(1)}s`);
    } catch (e) { console.error(e.message); await new Promise((r) => setTimeout(r, 3000)); } // job reappears after 120 s
  }
})();
