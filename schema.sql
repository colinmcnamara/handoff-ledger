-- Run once in the Supabase SQL editor.
create table if not exists public.checks (
  repo text primary key,
  score int not null,
  verdict text not null,
  signals jsonb not null,
  stars int,
  checked_at timestamptz not null default now()
);

-- Browsers read; only the server (service role, bypasses RLS) writes.
alter table public.checks enable row level security;
create policy "anyone can read checks" on public.checks for select using (true);

-- Live board.
alter publication supabase_realtime add table public.checks;

-- Handoff drafts: a queue that a worker on the maintainer's own machine pulls from.
-- The model never gets a public URL; Supabase only holds the job and the result.
create extension if not exists pgmq;
select pgmq.create('handoffs');

alter table public.checks add column if not exists handoff text;
alter table public.checks add column if not exists handoff_status text not null default 'queued';

create or replace function public.enqueue_handoff() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform pgmq.send('handoffs', jsonb_build_object('repo', new.repo));
  return new;
end $$;
create trigger checks_enqueue after insert on public.checks
  for each row execute function public.enqueue_handoff();

-- Worker API. Service role only.
create or replace function public.next_handoff() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m record; c public.checks;
begin
  select * into m from pgmq.read('handoffs', 120, 1);  -- hidden for 120 s, then retried
  if not found then return null; end if;
  update public.checks set handoff_status = 'drafting' where repo = m.message->>'repo' returning * into c;
  if c.repo is null then perform pgmq.delete('handoffs', m.msg_id); return null; end if;
  return jsonb_build_object('msg_id', m.msg_id, 'repo', c.repo, 'level', c.score, 'signals', c.signals);
end $$;

create or replace function public.finish_handoff(p_msg_id bigint, p_repo text, p_draft text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.checks set handoff = left(p_draft, 4000), handoff_status = 'ready' where repo = p_repo;
  perform pgmq.delete('handoffs', p_msg_id);
end $$;

revoke execute on function public.next_handoff(), public.finish_handoff(bigint, text, text), public.enqueue_handoff() from public, anon, authenticated;
grant execute on function public.next_handoff(), public.finish_handoff(bigint, text, text) to service_role;
