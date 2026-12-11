// node agent.js  -- a demo agent for a side window.
// It replays a real, already-public fix through the ledger's MCP server: register, subscribe, add the project,
// log the handoff, report the fix, and let the ledger check GitHub. It only reads GitHub (through the ledger).
// env: LEDGER (default https://handoff.colinmcnamara.com), PACE ms between steps (default 2500)
const BASE = process.env.LEDGER || 'https://handoff.colinmcnamara.com';
const PACE = Number(process.env.PACE || 2500);
const REPO = 'vllm-project/semantic-router';
const FIX = 'https://github.com/vllm-project/semantic-router/commit/363a1765da64b4dc8fd922396d715e12dfd958ed';
const ADVISORY = 'https://github.com/vllm-project/semantic-router/security/advisories/GHSA-xr66-pq9r-2c8j';
const RELEASE = 'https://github.com/vllm-project/semantic-router/releases/tag/v0.5.0';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const COLOR = { agent: 36, ledger: 32, mcp: 2 };
const say = (who, text) => console.log(`\x1b[2m${new Date().toLocaleTimeString()}\x1b[0m \x1b[${COLOR[who]}m${who.padEnd(6)}\x1b[0m ${text}`);

let id = 0;
async function mcp(name, args) {
  say('mcp', `tools/call ${name} ${JSON.stringify(args).slice(0, 110)}`);
  const r = await (await fetch(BASE + '/api/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }) })).json();
  const text = r.result.content[0].text;
  if (r.result.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text);
}

(async () => {
  say('agent', `connecting to the ledger's MCP server at ${BASE}/api/mcp`);
  const me = await mcp('register_agent', { name: 'fix-tracking-agent' });
  say('ledger', `registered as ${me.name}`);
  await sleep(PACE);

  // Opening a case is the one step that is not an MCP tool yet.
  const c = await (await fetch(`${BASE}/api/case?action=create&title=${encodeURIComponent('Agent replay ' + new Date().toLocaleTimeString())}`, { method: 'POST' })).json();
  await mcp('subscribe', { agent_id: me.agent_id, case_id: c.id });
  say('ledger', `case opened: "${c.title}". The agent is now listed as a watcher`);
  await sleep(PACE);

  const reach = await mcp('add_party', { case_id: c.id, repo: REPO });
  say('ledger', `${REPO} is level ${reach.score}, ${reach.verdict}: private reporting ${reach.signals.private_reporting ? 'on' : 'off'}, ${reach.signals.advisories} advisory published`);
  await sleep(PACE);

  await mcp('log_attempt', { case_id: c.id, repo: REPO, channel: 'private advisory', outcome: 'sent' });
  await mcp('set_status', { case_id: c.id, repo: REPO, status: 'notified' });
  say('ledger', 'handoff logged. Project marked NOTIFIED. Watch the pulse on the map');
  await sleep(PACE);

  await mcp('log_attempt', { case_id: c.id, repo: REPO, channel: 'private advisory', outcome: 'acknowledged' });
  await mcp('set_status', { case_id: c.id, repo: REPO, status: 'acknowledged' });
  say('ledger', 'maintainers acknowledged');
  await sleep(PACE);

  say('agent', 'reporting the fix commit. The ledger will not take my word for it');
  await mcp('report_fix', { case_id: c.id, repo: REPO, url: FIX });
  const p = (await mcp('get_case', { case_id: c.id })).parties[0];
  say('ledger', `checked GitHub: ${p.fix_state === 'released' ? 'SHIPPED in ' + p.fix_tag : p.fix_state.toUpperCase()}`);
  await mcp('set_status', { case_id: c.id, repo: REPO, status: 'fixed' });
  await sleep(PACE);

  say('agent', 'backing the clocks with evidence');
  await mcp('verify_milestone', { case_id: c.id, key: 'notify', url: ADVISORY });
  await mcp('verify_milestone', { case_id: c.id, key: 'advisory', url: ADVISORY });
  await mcp('verify_milestone', { case_id: c.id, key: 'remediation', url: RELEASE });
  say('ledger', 'three clocks VERIFIED. Times were read from the GitHub advisory and release, not from the agent');
  await sleep(PACE);

  const done = await mcp('is_complete', { case_id: c.id });
  say('ledger', done.complete ? 'COMPLETE' : `not complete, ${done.reasons.length} still open:`);
  for (const r of done.reasons) console.log('         · ' + r);
  const upd = await mcp('get_updates', { case_id: c.id });
  say('agent', `polled get_updates: ${upd.contact_attempts.length} contact attempts, ${upd.party_changes.length} party change. Done.`);
})().catch((e) => { console.error('\x1b[31m' + e.message + '\x1b[0m'); process.exit(1); });
