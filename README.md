# Handoff ledger

Finding a security bug is fast now. Getting it to the right people is still email. This is a ledger for the handoffs in a coordinated disclosure: who needs to know, by when, and whether the fix shipped.

Built from scratch at Supabase Builder Day Austin, 2026-12-10.

## What it does

- **Cases with clocks.** Start a case and the notification timelines from [SAFE v1.0](https://github.com/OpenSecureAIAlliance/wg-safe/blob/main/SAFE.md) count down live: immediate, 72 hours, 4 business days, 14, 30 and 90 days. This is a personal project, not affiliated with or endorsed by the Open Secure AI Alliance.
- **Who needs to know.** Add a GitHub repo. Public GitHub data places it on a ladder: 0 unreachable, 1 reachable (private vulnerability reporting or a security contact), 2 responsive (advisories published). Step each project through identified, notified, acknowledged, fixed.
- **Did the fix ship?** Attach a pull request or commit. The ledger asks GitHub whether it is open, merged, or contained in the latest release tag.
- **Sealed findings.** The finding text is hashed in the browser with a random salt. Only the SHA-256 commitment and its arrival time are stored, written once. It is commit and reveal, not a zero-knowledge proof.
- **First-contact notes from a model that stays home.** Each added project goes into a Supabase Queue. `worker.js` runs on my own machine, pulls the job, and has a local open-weight model (Qwen4-35B with the [Spellbreaker](https://spellbreak.ai/blog/how-spellbreaker-works/) LoRA, served by vLLM) draft a note. The model has no public address. Notes carry no vulnerability details and a person sends each one.
- **For agents.** An MCP server at `/api/mcp` (JSON-RPC over HTTP). Read: `list_cases`, `get_case`, `check_reachability`. Write, with the same validation as the site: `add_party`, `set_status`, `log_attempt`, `report_fix`, `verify_milestone`, `wait_on`. Fix and milestone reports are checked against GitHub before they are stored. Add it to Claude Code with `claude mcp add --transport http handoff https://handoff.colinmcnamara.com/api/mcp`.
- **Live.** Every change reaches every open page through Supabase Realtime. The network view is three.js.

## Files

- `index.html`: the whole UI.
- `api/case.js`, `api/check.js`, `api/config.js`: Vercel functions. All writes go through them with the service role; browsers hold a read-only key.
- `worker.js`: the queue worker for the local model.
- `schema.sql`, `schema2.sql`: tables, row level security (anyone reads, only the server writes), the pgmq queue and its trigger, Realtime.
- `test.js`: `node test.js`

## Run it

1. Create a Supabase project. Run `schema.sql`, then `schema2.sql`.
2. Set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` in Vercel. `GITHUB_TOKEN` is optional and needs no scopes; it raises the GitHub rate limit.
3. `vercel --prod`
4. Next to an OpenAI-compatible model: `SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node worker.js`

## State after the event

The live site stays up as a read-mostly demo. The queue worker is stopped, so new projects keep a queued note until it runs again (`node worker.js`). File uploads are switched off (the storage insert policy is dropped; see `schema5.sql`). The server has no GitHub token, so GitHub checks use the anonymous rate limit.

## Limits

No sign-in yet: anyone can edit an unlocked case, and titles are public. Fix tracking looks at the latest release only. Business days skip weekends, not holidays.

## License

MIT. See [LICENSE](LICENSE).
